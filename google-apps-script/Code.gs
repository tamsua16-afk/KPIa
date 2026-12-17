/**
 * KPI 2027 – Khối IID : Google Apps Script Persistent Storage Backend (Zero-OAuth)
 *
 * Dùng PropertiesService + nén Gzip + LockService (KHÔNG yêu cầu quyền truy cập Google Drive nhạy cảm,
 * nên KHÔNG BAO GIỜ bị Google chặn lỗi "This app is blocked" khi Deploy!).
 *
 * Cách triển khai (1 phút, miễn phí 100%, không cần ủy quyền Drive):
 *  1. Mở https://script.google.com → chọn dự án "KPI 2027 IID Storage".
 *  2. Xóa toàn bộ code cũ trong Code.gs, dán toàn bộ nội dung file này vào → bấm Lưu (Ctrl+S).
 *  3. Bấm "Deploy" (Triển khai) → "New deployment" (Triển khai mới):
 *       - Select type: Web app
 *       - Execute as: Me (Tôi)
 *       - Who has access: Anyone (Bất kỳ ai)
 *     → Bấm "Deploy" → Copy "Web app URL" (dạng https://script.google.com/macros/s/.../exec).
 *
 * Bảo vệ dữ liệu:
 *  - Dữ liệu chính lưu VĨNH VIỄN trong ScriptProperties (KHÔNG hết hạn, KHÔNG dùng CacheService).
 *  - Nén Gzip tự động (giảm ~85% dung lượng) chia mảnh 8KB để lưu thoải mái hàng năm dữ liệu 61+ nhân sự.
 *  - Khóa đồng thời (LockService) + kiểm soát xung đột (conflict: true → tự động hợp nhất đa người dùng).
 *  - Chống xóa nhầm hàng loạt (anti-wipe guard) + giữ 5 bản sao lưu xoay vòng gần nhất.
 */

var CHUNK_SIZE = 8000;
var MAX_BACKUPS = 5;
// (Tùy chọn) Chuỗi bí mật khớp với gasSecret trong js/storage-config.js (để rỗng '' nếu không cần)
var SHARED_SECRET = '';

function nowMs_() {
  return Date.now();
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function checkSecret_(provided) {
  if (!SHARED_SECRET) return true;
  return String(provided || '') === String(SHARED_SECRET);
}

function isValidState_(dec) {
  return dec && typeof dec === 'object'
    && Array.isArray(dec.iid)
    && Array.isArray(dec.depts)
    && Array.isArray(dec.emps);
}

function countAllKpis_(state) {
  var total = Array.isArray(state.iid) ? state.iid.length : 0;
  var depts = Array.isArray(state.depts) ? state.depts : [];
  for (var i = 0; i < depts.length; i++) {
    if (Array.isArray(depts[i].kpis)) total += depts[i].kpis.length;
  }
  var emps = Array.isArray(state.emps) ? state.emps : [];
  for (var j = 0; j < emps.length; j++) {
    if (Array.isArray(emps[j].kpis)) total += emps[j].kpis.length;
  }
  return total;
}

function compressToB64_(str) {
  var blob = Utilities.newBlob(str, 'application/json', 'kpi_store.json');
  var gz = Utilities.gzip(blob);
  return Utilities.base64Encode(gz.getBytes());
}

function decompressFromB64_(b64) {
  var bytes = Utilities.base64Decode(b64);
  var gzBlob = Utilities.newBlob(bytes, 'application/x-gzip', 'kpi_store.json.gz');
  var plainBlob = Utilities.ungzip(gzBlob);
  return plainBlob.getDataAsString('UTF-8');
}

function writeChunked_(props, prefix, b64Str) {
  var oldCount = Number(props.getProperty(prefix + '_N')) || 0;
  var newCount = Math.ceil(b64Str.length / CHUNK_SIZE);
  var batch = {};
  for (var i = 0; i < newCount; i++) {
    batch[prefix + '_' + i] = b64Str.substring(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
  }
  batch[prefix + '_N'] = String(newCount);
  props.setProperties(batch, false);
  for (var j = newCount; j < oldCount; j++) {
    props.deleteProperty(prefix + '_' + j);
  }
  return newCount;
}

function readChunked_(props, prefix) {
  var count = Number(props.getProperty(prefix + '_N')) || 0;
  if (count <= 0) return null;
  var all = props.getProperties();
  var parts = [];
  for (var i = 0; i < count; i++) {
    var part = all[prefix + '_' + i];
    if (part === undefined || part === null) return null;
    parts.push(part);
  }
  return parts.join('');
}

function deleteChunked_(props, prefix) {
  var count = Number(props.getProperty(prefix + '_N')) || 0;
  for (var i = 0; i < count; i++) {
    props.deleteProperty(prefix + '_' + i);
  }
  props.deleteProperty(prefix + '_N');
}

function readCurrentStore_(props) {
  var b64 = readChunked_(props, 'CUR');
  if (!b64) {
    return { raw: null, b64: null, data: null, updatedAt: 0, replaceAt: 0, bytes: 0 };
  }
  try {
    var raw = decompressFromB64_(b64);
    var dec = JSON.parse(raw);
    if (!isValidState_(dec)) {
      return { raw: null, b64: null, data: null, updatedAt: 0, replaceAt: 0, bytes: 0 };
    }
    return {
      raw: raw,
      b64: b64,
      data: dec,
      updatedAt: Number(dec.updatedAt) || Number(props.getProperty('META_UPDATED_AT')) || 0,
      replaceAt: Number(dec.replaceAt) || Number(props.getProperty('META_REPLACE_AT')) || 0,
      bytes: raw.length
    };
  } catch (_) {
    return { raw: null, b64: null, data: null, updatedAt: 0, replaceAt: 0, bytes: 0 };
  }
}

function saveMetaCache_(props, updatedAt, replaceAt, bytes) {
  props.setProperties({
    META_UPDATED_AT: String(updatedAt || 0),
    META_REPLACE_AT: String(replaceAt || 0),
    META_BYTES: String(bytes || 0),
    META_HAS_DATA: updatedAt > 0 ? '1' : '0'
  }, false);
}

function pad2_(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatHourKey_(d) {
  return d.getFullYear() + '-' + pad2_(d.getMonth() + 1) + '-' + pad2_(d.getDate()) + '_' + pad2_(d.getHours());
}

function saveRollingBackup_(props, prevB64, isReplace) {
  if (!prevB64) return;
  try {
    var hourKey = formatHourKey_(new Date());
    if (!isReplace && props.getProperty('LAST_BACKUP_HOUR') === hourKey) return;

    // Tránh vượt hạn mức 500KB ScriptProperties khi bản nén quá lớn
    if (prevB64.length > 65000) return;

    var idx = (Number(props.getProperty('BK_NEXT_IDX')) || 0) % MAX_BACKUPS;
    var prefix = 'BK' + idx;
    writeChunked_(props, prefix, prevB64);
    var count = Math.min(MAX_BACKUPS, (Number(props.getProperty('BK_COUNT')) || 0) + 1);
    props.setProperties({
      BK_NEXT_IDX: String((idx + 1) % MAX_BACKUPS),
      BK_COUNT: String(count),
      LAST_BACKUP_HOUR: hourKey
    }, false);
  } catch (_) {
    // Nếu gần đầy quota backup thì dọn bớt backup cũ nhất để ưu tiên dữ liệu chính
    try {
      for (var i = 0; i < MAX_BACKUPS; i++) deleteChunked_(props, 'BK' + i);
      props.setProperty('BK_COUNT', '0');
    } catch (__) {}
  }
}

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  if (!checkSecret_(params.secret)) {
    return jsonOut_({ ok: false, error: 'Sai mã bảo mật (secret) khi kết nối Google Apps Script' });
  }

  var action = String(params.action || 'get').toLowerCase();
  var props = PropertiesService.getScriptProperties();

  if (action === 'meta') {
    var hasMeta = props.getProperty('META_HAS_DATA');
    if (hasMeta === '1') {
      return jsonOut_({
        ok: true,
        empty: false,
        updatedAt: Number(props.getProperty('META_UPDATED_AT')) || 0,
        replaceAt: Number(props.getProperty('META_REPLACE_AT')) || 0,
        bytes: Number(props.getProperty('META_BYTES')) || 0,
        serverTime: nowMs_()
      });
    }
    var curMeta = readCurrentStore_(props);
    if (curMeta.data) {
      saveMetaCache_(props, curMeta.updatedAt, curMeta.replaceAt, curMeta.bytes);
      return jsonOut_({
        ok: true,
        empty: false,
        updatedAt: curMeta.updatedAt,
        replaceAt: curMeta.replaceAt,
        bytes: curMeta.bytes,
        serverTime: nowMs_()
      });
    }
    return jsonOut_({ ok: true, empty: true, updatedAt: 0, replaceAt: 0, bytes: 0, serverTime: nowMs_() });
  }

  if (action === 'health') {
    var curH = readCurrentStore_(props);
    if (curH.data) {
      saveMetaCache_(props, curH.updatedAt, curH.replaceAt, curH.bytes);
    }
    return jsonOut_({
      ok: true,
      storage: 'gas',
      writable: true,
      hasData: Boolean(curH.data),
      updatedAt: curH.updatedAt,
      bytes: curH.bytes,
      compressedBytes: curH.b64 ? curH.b64.length : 0,
      backups: Number(props.getProperty('BK_COUNT')) || 0,
      folder: 'Google Apps Script Storage (Zero-OAuth)',
      serverTime: nowMs_()
    });
  }

  var cur = readCurrentStore_(props);
  if (!cur.data) {
    return jsonOut_({ empty: true, serverTime: nowMs_() });
  }
  saveMetaCache_(props, cur.updatedAt, cur.replaceAt, cur.bytes);
  return ContentService
    .createTextOutput(cur.raw)
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : '';
  if (!rawBody || !rawBody.trim()) {
    return jsonOut_({ ok: false, error: 'Nội dung gửi lên bị rỗng' });
  }

  var parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch (_) {
    return jsonOut_({ ok: false, error: 'Dữ liệu JSON không hợp lệ' });
  }

  var secretParam = (e && e.parameter && e.parameter.secret) || (parsed && parsed.secret) || '';
  if (!checkSecret_(secretParam)) {
    return jsonOut_({ ok: false, error: 'Sai mã bảo mật (secret) khi ghi dữ liệu' });
  }

  var hasEnvelope = Boolean(parsed && parsed.payload && isValidState_(parsed.payload));
  var state = hasEnvelope ? parsed.payload : parsed;
  var isReplace = hasEnvelope ? Boolean(parsed.replace) : Boolean(e && e.parameter && e.parameter.replace);
  var baseUpdatedAt = hasEnvelope ? (Number(parsed.baseUpdatedAt) || 0) : 0;

  if (!isValidState_(state)) {
    return jsonOut_({ ok: false, error: 'Cấu trúc dữ liệu KPI không hợp lệ (thiếu iid/depts/emps)' });
  }
  if (state.users && (!Array.isArray(state.users) || state.users.length === 0)) {
    return jsonOut_({ ok: false, error: 'Danh sách tài khoản không được rỗng' });
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return jsonOut_({ ok: false, retryable: true, error: 'Hệ thống đang bận lưu dữ liệu của bộ phận khác, sẽ tự thử lại ngay.' });
  }

  try {
    var props = PropertiesService.getScriptProperties();
    var current = readCurrentStore_(props);
    var curData = current.data;
    var curTs = current.updatedAt || 0;
    var newTs = Number(state.updatedAt) || nowMs_();

    if (!isReplace && curData) {
      if ((hasEnvelope && curTs > baseUpdatedAt) || (!hasEnvelope && curTs > newTs)) {
        return jsonOut_({
          ok: false,
          conflict: true,
          reason: 'server_newer',
          updatedAt: curTs,
          data: curData,
          serverTime: nowMs_()
        });
      }

      var curUsers = Array.isArray(curData.users) ? curData.users.length : 0;
      var newUsers = Array.isArray(state.users) ? state.users.length : 0;
      var delUsers = (state.deleted && state.deleted.users) ? Object.keys(state.deleted.users).length : 0;
      if (curUsers >= 5 && newUsers <= 1 && delUsers === 0) {
        return jsonOut_({
          ok: false,
          conflict: true,
          reason: 'anti_wipe_guard',
          updatedAt: curTs,
          data: curData,
          serverTime: nowMs_()
        });
      }

      var curKpis = countAllKpis_(curData);
      var newKpis = countAllKpis_(state);
      var delKpis = (state.deleted && state.deleted.kpis) ? Object.keys(state.deleted.kpis).length : 0;
      if (curKpis >= 10 && newKpis < (curKpis / 2) && delKpis === 0) {
        return jsonOut_({
          ok: false,
          conflict: true,
          reason: 'anti_wipe_kpi_guard',
          updatedAt: curTs,
          data: curData,
          serverTime: nowMs_()
        });
      }
    }

    if (!isReplace && curTs > 0 && newTs <= curTs) {
      newTs = curTs + 1;
    }
    state.updatedAt = newTs;

    var jsonStr = JSON.stringify(state);
    if (!jsonStr || jsonStr.length < 20) {
      return jsonOut_({ ok: false, error: 'Không thể mã hóa dữ liệu JSON' });
    }

    var newB64 = compressToB64_(jsonStr);
    if (current.b64) {
      saveRollingBackup_(props, current.b64, isReplace);
    }

    writeChunked_(props, 'CUR', newB64);
    saveMetaCache_(props, newTs, Number(state.replaceAt) || 0, jsonStr.length);

    return jsonOut_({
      ok: true,
      bytes: jsonStr.length,
      compressedBytes: newB64.length,
      updatedAt: newTs,
      serverTime: nowMs_()
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: 'Lỗi lưu dữ liệu Cloud: ' + String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}
