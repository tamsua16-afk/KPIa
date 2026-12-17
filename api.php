<?php
/**
 * KPI 2027 – Khối IID : Server-side Persistent JSON Storage API (Plesk / cPanel / Apache / Nginx / PHP)
 *
 * Cơ chế bảo vệ dữ liệu tuyệt đối:
 *  - Ghi trực tiếp vào ổ đĩa bền vững của máy chủ (data/kpi_store.json) — KHÔNG dùng /tmp dễ bị dọn sau reboot.
 *  - Khóa tệp (flock LOCK_EX / LOCK_SH) + ghi nguyên tử (temp file + rename) chống hỏng JSON khi nhiều bộ phận lưu đồng thời.
 *  - Kiểm soát xung đột phiên bản (HTTP 409 Conflict + trả về dữ liệu mới nhất) giúp trình duyệt tự hợp nhất (merge) thay vì ghi đè mất KPI.
 *  - Chống xóa nhầm dữ liệu hàng loạt (anti-wipe guard) khi một trình duyệt cũ/rỗng đẩy nhầm lên.
 *  - Tự động sao lưu xoay vòng mỗi giờ (data/backups/kpi_YYYY-MM-DD_HH.json, giữ 72 bản) và trước mỗi lần Reset/Import.
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
header('Expires: 0');

$dataDir = __DIR__ . '/data';
$backupDir = $dataDir . '/backups';
$storeFile = $dataDir . '/kpi_store.json';
$fallbackFile = __DIR__ . '/kpi_store.json';
$lockFile = $dataDir . '/.kpi_store.lock';

if (!is_dir($dataDir)) {
  @mkdir($dataDir, 0775, true);
}

$denyAllHtaccess = "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Order deny,allow\n  Deny from all\n</IfModule>\n";

if (is_dir($dataDir) && is_writable($dataDir)) {
  if (!is_dir($backupDir)) {
    @mkdir($backupDir, 0775, true);
  }
  if (is_dir($backupDir) && is_writable($backupDir) && !file_exists($backupDir . '/.htaccess')) {
    @file_put_contents($backupDir . '/.htaccess', $denyAllHtaccess);
  }
}

function now_ms(): float {
  return (float)round(microtime(true) * 1000);
}

function respond_json(int $status, array $payload): void {
  http_response_code($status);
  echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}

function is_valid_state($dec): bool {
  return is_array($dec)
    && isset($dec['iid']) && is_array($dec['iid'])
    && isset($dec['depts']) && is_array($dec['depts'])
    && isset($dec['emps']) && is_array($dec['emps']);
}

function read_latest_store(array $candidates): array {
  $bestRaw = null;
  $bestDec = null;
  $bestTs = -1.0;
  $bestFile = null;

  foreach ($candidates as $file) {
    if (!$file || !file_exists($file) || !is_readable($file)) continue;
    $raw = @file_get_contents($file);
    if ($raw === false || strlen(trim($raw)) <= 2) continue;
    $dec = @json_decode($raw, true);
    if (!is_valid_state($dec)) continue;
    $ts = isset($dec['updatedAt']) && is_numeric($dec['updatedAt'])
      ? (float)$dec['updatedAt']
      : ((float)@filemtime($file) * 1000.0);
    if ($ts >= $bestTs) {
      $bestTs = $ts;
      $bestRaw = $raw;
      $bestDec = $dec;
      $bestFile = $file;
    }
  }

  return [
    'raw' => $bestRaw,
    'data' => $bestDec,
    'updatedAt' => $bestTs > 0 ? $bestTs : 0,
    'file' => $bestFile
  ];
}

function atomic_write_file(string $target, string $content) {
  $dir = dirname($target);
  if (!is_dir($dir) || !is_writable($dir)) {
    return false;
  }
  $tmp = $target . '.tmp.' . getmypid() . '.' . mt_rand(10000, 99999);
  $fp = @fopen($tmp, 'wb');
  if (!$fp) return false;
  $len = strlen($content);
  $written = @fwrite($fp, $content);
  @fflush($fp);
  @fclose($fp);

  if ($written !== $len) {
    @unlink($tmp);
    return false;
  }

  if (@rename($tmp, $target)) {
    return $written;
  }

  // Fallback cho một số hệ thống tệp Windows/NFS không cho rename đè file đang tồn tại
  $copied = @copy($tmp, $target);
  @unlink($tmp);
  return $copied ? $written : false;
}

function create_backup(string $sourceFile, string $backupDir, bool $isReplace): void {
  if (!file_exists($sourceFile) || !is_readable($sourceFile)) return;
  if (!is_dir($backupDir)) @mkdir($backupDir, 0775, true);
  if (!is_dir($backupDir) || !is_writable($backupDir)) return;

  if ($isReplace) {
    $dest = $backupDir . '/kpi_pre_replace_' . date('Y-m-d_H-i-s') . '.json';
    @copy($sourceFile, $dest);
    $files = glob($backupDir . '/kpi_pre_replace_*.json') ?: [];
    sort($files);
    if (count($files) > 20) {
      foreach (array_slice($files, 0, count($files) - 20) as $old) {
        @unlink($old);
      }
    }
    return;
  }

  $hourly = $backupDir . '/kpi_' . date('Y-m-d_H') . '.json';
  if (!file_exists($hourly)) {
    @copy($sourceFile, $hourly);
    $files = glob($backupDir . '/kpi_[0-9][0-9][0-9][0-9]-*.json') ?: [];
    sort($files);
    if (count($files) > 72) {
      foreach (array_slice($files, 0, count($files) - 72) as $old) {
        @unlink($old);
      }
    }
  }
}

function acquire_lock(string $lockFile, int $mode) {
  $dir = dirname($lockFile);
  if (!is_dir($dir) || !is_writable($dir)) {
    return null;
  }
  $fp = @fopen($lockFile, 'c+');
  if (!$fp) return null;
  if (!@flock($fp, $mode)) {
    @fclose($fp);
    return null;
  }
  return $fp;
}

function release_lock($fp): void {
  if (is_resource($fp)) {
    @flock($fp, LOCK_UN);
    @fclose($fp);
  }
}

function count_all_kpis(array $state): int {
  $total = isset($state['iid']) && is_array($state['iid']) ? count($state['iid']) : 0;
  foreach (($state['depts'] ?? []) as $d) {
    if (isset($d['kpis']) && is_array($d['kpis'])) $total += count($d['kpis']);
  }
  foreach (($state['emps'] ?? []) as $e) {
    if (isset($e['kpis']) && is_array($e['kpis'])) $total += count($e['kpis']);
  }
  return $total;
}

$candidates = [$storeFile, $fallbackFile];
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
  $lock = acquire_lock($lockFile, LOCK_SH);
  $current = read_latest_store($candidates);
  release_lock($lock);

  // Kiểm tra sức khỏe server & quyền ghi thư mục
  if (isset($_GET['health'])) {
    $writable = (is_dir($dataDir) && is_writable($dataDir)) || is_writable(__DIR__);
    $backups = is_dir($backupDir) ? count(glob($backupDir . '/*.json') ?: []) : 0;
    respond_json(200, [
      'ok' => true,
      'storage' => 'php',
      'php' => PHP_VERSION,
      'writable' => $writable,
      'hasData' => $current['raw'] !== null,
      'updatedAt' => $current['updatedAt'],
      'bytes' => $current['raw'] !== null ? strlen($current['raw']) : 0,
      'backups' => $backups,
      'serverTime' => now_ms()
    ]);
  }

  // Kiểm tra nhanh mốc thời gian (polling nhẹ ~100 byte)
  if (isset($_GET['meta'])) {
    if ($current['raw'] === null) {
      respond_json(200, [
        'ok' => true,
        'empty' => true,
        'updatedAt' => 0,
        'replaceAt' => 0,
        'bytes' => 0,
        'serverTime' => now_ms()
      ]);
    }
    respond_json(200, [
      'ok' => true,
      'empty' => false,
      'updatedAt' => $current['updatedAt'],
      'replaceAt' => isset($current['data']['replaceAt']) && is_numeric($current['data']['replaceAt']) ? (float)$current['data']['replaceAt'] : 0,
      'bytes' => strlen($current['raw']),
      'serverTime' => now_ms()
    ]);
  }

  if ($current['raw'] !== null) {
    echo $current['raw'];
    exit;
  }

  respond_json(200, ['empty' => true, 'serverTime' => now_ms()]);
}

if ($method === 'POST') {
  $rawBody = file_get_contents('php://input');
  if ((!$rawBody || !strlen(trim($rawBody))) && isset($_POST['payload'])) {
    $rawBody = $_POST['payload'];
  }
  if (!$rawBody || !strlen(trim($rawBody))) {
    respond_json(400, ['ok' => false, 'error' => 'Nội dung gửi lên bị rỗng']);
  }

  $parsed = @json_decode($rawBody, true);
  if (!is_array($parsed)) {
    respond_json(400, ['ok' => false, 'error' => 'Dữ liệu JSON không hợp lệ']);
  }

  // Hỗ trợ cả định dạng bọc { payload, baseUpdatedAt, replace } lẫn định dạng state trực tiếp
  $isReplace = false;
  $hasEnvelope = false;
  $baseUpdatedAt = 0.0;
  if (isset($parsed['payload']) && is_array($parsed['payload']) && is_valid_state($parsed['payload'])) {
    $hasEnvelope = true;
    $state = $parsed['payload'];
    $isReplace = !empty($parsed['replace']);
    $baseUpdatedAt = isset($parsed['baseUpdatedAt']) && is_numeric($parsed['baseUpdatedAt']) ? (float)$parsed['baseUpdatedAt'] : 0.0;
  } else {
    $state = $parsed;
    $isReplace = !empty($_GET['replace']);
  }

  if (!is_valid_state($state)) {
    respond_json(400, ['ok' => false, 'error' => 'Cấu trúc dữ liệu KPI không hợp lệ (thiếu iid/depts/emps)']);
  }
  if (isset($state['users']) && (!is_array($state['users']) || count($state['users']) === 0)) {
    respond_json(400, ['ok' => false, 'error' => 'Danh sách tài khoản không được rỗng']);
  }

  $lock = acquire_lock($lockFile, LOCK_EX);
  try {
    $current = read_latest_store($candidates);
    $curData = $current['data'];
    $curTs = (float)$current['updatedAt'];
    $newTs = isset($state['updatedAt']) && is_numeric($state['updatedAt']) ? (float)$state['updatedAt'] : (float)now_ms();

    if (!$isReplace && $curData !== null) {
      // 1) Kiểm soát xung đột phiên bản (Optimistic Concurrency Control)
      // Nếu client chưa từng đồng bộ bản mới nhất trên server (baseUpdatedAt < curTs) thì trả 409 kèm bản mới nhất để client merge trước khi ghi
      if (($hasEnvelope && $curTs > $baseUpdatedAt) || (!$hasEnvelope && $curTs > $newTs)) {
        release_lock($lock);
        respond_json(409, [
          'ok' => false,
          'conflict' => true,
          'reason' => 'server_newer',
          'updatedAt' => $curTs,
          'data' => $curData,
          'serverTime' => now_ms()
        ]);
      }

      // 2) Chống ghi đè xóa nhầm dữ liệu hàng loạt từ một trình duyệt rỗng/lỗi
      $curUsers = is_array($curData['users'] ?? null) ? count($curData['users']) : 0;
      $newUsers = is_array($state['users'] ?? null) ? count($state['users']) : 0;
      $delUsers = is_array($state['deleted']['users'] ?? null) ? count($state['deleted']['users']) : 0;
      if ($curUsers >= 5 && $newUsers <= 1 && $delUsers === 0) {
        release_lock($lock);
        respond_json(409, [
          'ok' => false,
          'conflict' => true,
          'reason' => 'anti_wipe_guard',
          'updatedAt' => $curTs,
          'data' => $curData,
          'serverTime' => now_ms()
        ]);
      }

      $curKpis = count_all_kpis($curData);
      $newKpis = count_all_kpis($state);
      $delKpis = is_array($state['deleted']['kpis'] ?? null) ? count($state['deleted']['kpis']) : 0;
      if ($curKpis >= 10 && $newKpis < ($curKpis / 2) && $delKpis === 0) {
        release_lock($lock);
        respond_json(409, [
          'ok' => false,
          'conflict' => true,
          'reason' => 'anti_wipe_kpi_guard',
          'updatedAt' => $curTs,
          'data' => $curData,
          'serverTime' => now_ms()
        ]);
      }
    }

    // Đảm bảo updatedAt luôn tăng đơn điệu trên server
    if (!$isReplace && $curTs > 0 && $newTs <= $curTs) {
      $newTs = $curTs + 1;
    }
    $state['updatedAt'] = $newTs;

    $jsonToWrite = json_encode($state, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($jsonToWrite === false || strlen($jsonToWrite) < 20) {
      release_lock($lock);
      respond_json(500, ['ok' => false, 'error' => 'Không thể mã hóa dữ liệu JSON trên máy chủ']);
    }

    // Sao lưu bản trước khi ghi đè
    if ($current['file'] !== null) {
      create_backup($current['file'], $backupDir, $isReplace);
    }

    // Chỉ ghi vào thư mục bền vững trên Hosting (data/kpi_store.json hoặc kpi_store.json) — KHÔNG dùng /tmp
    $written = false;
    $targetWritten = null;
    foreach ($candidates as $target) {
      $w = atomic_write_file($target, $jsonToWrite);
      if ($w !== false) {
        $written = $w;
        $targetWritten = $target;
        break;
      }
    }

    // Nếu trước đây lưu ở fallbackFile mà nay đã ghi được vào data/kpi_store.json thì dọn bản cũ lệch pha
    if ($written !== false && $targetWritten === $storeFile && file_exists($fallbackFile) && is_writable($fallbackFile)) {
      @unlink($fallbackFile);
    }

    release_lock($lock);

    if ($written === false) {
      respond_json(500, [
        'ok' => false,
        'error' => 'Máy chủ không có quyền ghi vào thư mục data/ (hãy cấp quyền 775 cho thư mục data trên Plesk/cPanel)'
      ]);
    }

    respond_json(200, [
      'ok' => true,
      'bytes' => $written,
      'updatedAt' => $newTs,
      'serverTime' => now_ms()
    ]);
  } catch (Throwable $e) {
    release_lock($lock);
    respond_json(500, ['ok' => false, 'error' => 'Lỗi máy chủ khi lưu dữ liệu: ' . $e->getMessage()]);
  }
}

respond_json(405, ['ok' => false, 'error' => 'Phương thức không được hỗ trợ']);
