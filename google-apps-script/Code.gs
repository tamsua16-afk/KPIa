/**
 * KPI 2027 – Khối IID : Google Apps Script Persistent Storage Backend (Lưu vĩnh viễn trên Google Drive)
 *
 * Cách triển khai (mất 2 phút, miễn phí 100%, không cần thẻ tín dụng):
 *  1. Mở https://script.google.com → bấm "New project" (Dự án mới) → đặt tên "KPI 2027 IID Storage".
 *  2. Xóa code mặc định trong file Code.gs và dán toàn bộ nội dung file này vào → bấm Lưu (Ctrl+S).
 *  3. (Tùy chọn bảo mật) Đổi SHARED_SECRET bên dưới thành 1 chuỗi bí mật bất kỳ (và điền giống hệt vào js/storage-config.js).
 *  4. Bấm "Deploy" (Triển khai) → "New deployment" (Triển khai mới):
 *       - Select type (Chọn loại): Web app (Ứng dụng web)
 *       - Execute as (Thực thi dưới tên): Me (Tôi)
 *       - Who has access (Ai có quyền truy cập): Anyone (Bất kỳ ai)
 *     → Bấm "Deploy", cấp quyền truy cập Google Drive cho script.
 *  5. Copy đường link "Web app URL" (dạng https://script.google.com/macros/s/.../exec)
 *     dán vào trường `gasUrl` trong file `js/storage-config.js` rồi đẩy lên Hosting Plesk.
 *
 * Bảo vệ dữ liệu:
 *  - Dữ liệu chính lưu vĩnh viễn tại Google Drive: thư mục "KPI_2027_IID_Storage" → file "kpi_store.json".
 *  - Tự động khóa đồng thời (LockService) chống ghi đè khi nhiều bộ phận lưu cùng lúc.
 *  - Kiểm soát xung đột phiên bản (conflict: true → trả về dữ liệu mới nhất để trình duyệt tự hợp nhất).
 *  - Chống xóa nhầm hàng loạt (anti-wipe guard).
 *  - Tự động sao lưu theo giờ vào thư mục "KPI_2027_IID_Storage/backups" (giữ 72 bản gần nhất + 20 bản trước Reset/Import).
 */

var FOLDER_NAME = 'KPI_2027_IID_Storage';
var BACKUP_FOLDER_NAME = 'backups';
var STORE_FILE_NAME = 'kpi_store.json';
// (Tùy chọn) Đặt chuỗi bí mật để chỉ web KPI của bạn mới gọi được API này (để rỗng '' nếu không cần)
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

function getOrCreateFolder_(props, propKey, name, parentFolder) {
  var savedId = props.getProperty(propKey);
  if (savedId) {
    try {
      var existing = DriveApp.getFolderById(savedId);
      if (!existing.isTrashed()) return existing;
    } catch (_) {}
  }
  var iter = parentFolder
    ? parentFolder.getFoldersByName(name)
    : DriveApp.getFoldersByName(name);
  var folder = iter.hasNext()
    ? iter.next()
    : (parentFolder ? parentFolder.createFolder(name) : DriveApp.createFolder(name));
  props.setProperty(propKey, folder.getId());
  return folder;
}

function getStoreFile_(props, createIfMissing) {
  var savedId = props.getProperty('STORE_FILE_ID');
  if (savedId) {
    try {
      var f = DriveApp.getFileById(savedId);
      if (!f.isTrashed()) return f;
    } catch (_) {}
  }
  var rootFolder = getOrCreateFolder_(props, 'ROOT_FOLDER_ID', FOLDER_NAME, null);
  var iter = rootFolder.getFilesByName(STORE_FILE_NAME);
  if (iter.hasNext()) {
    var found = iter.next();
    props.setProperty('STORE_FILE_ID', found.getId());
    return found;
  }
  if (!createIfMissing) return null;
  var created = rootFolder.createFile(STORE_FILE_NAME, '{}', MimeType.PLAIN_TEXT);
  props.setProperty('STORE_FILE_ID', created.getId());
  return created;
}

function readCurrentStore_(props) {
  var file = getStoreFile_(props, false);
  if (!file) {
    return { raw: null, data: null, updatedAt: 0, replaceAt: 0, bytes: 0, file: null };
  }
  var raw = file.getBlob().getDataAsString('UTF-8');
  if (!raw || raw.trim().length <= 2) {
    return { raw: null, data: null, updatedAt: 0, replaceAt: 0, bytes: 0, file: file };
  }
  try {
    var dec = JSON.parse(raw);
    if (!isValidState_(dec)) {
      return { raw: null, data: null, updatedAt: 0, replaceAt: 0, bytes: 0, file: file };
    }
    var ts = Number(dec.updatedAt) || file.getLastUpdated().getTime() || 0;
    var rAt = Number(dec.replaceAt) || 0;
    return { raw: raw, data: dec, updatedAt: ts, replaceAt: rAt, bytes: raw.length, file: file };
  } catch (_) {
    return { raw: null, data: null, updatedAt: 0, replaceAt: 0, bytes: 0, file: file };
  }
}

function saveMetaCache_(props, updatedAt, replaceAt, bytes) {
  props.setProperties({
    META_UPDATED_AT: String(updatedAt || 0),
    META_REPLACE_AT: String(replaceAt || 0),
    META_BYTES: String(bytes || 0),
    META_HAS_DATA: updatedAt > 0 ? '1' : '0'
  });
}

function pad2_(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatHourKey_(d) {
  return d.getFullYear() + '-' + pad2_(d.getMonth() + 1) + '-' + pad2_(d.getDate()) + '_' + pad2_(d.getHours());
}

function formatSecKey_(d) {
  return formatHourKey_(d) + '-' + pad2_(d.getMinutes()) + '-' + pad2_(d.getSeconds());
}

function createBackup_(props, rawContent, isReplace) {
  if (!rawContent || rawContent.length <= 2) return;
  try {
    var now = new Date();
    var rootFolder = getOrCreateFolder_(props, 'ROOT_FOLDER_ID', FOLDER_NAME, null);
    var backupFolder = getOrCreateFolder_(props, 'BACKUP_FOLDER_ID', BACKUP_FOLDER_NAME, rootFolder);

    if (isReplace) {
      var nameR = 'kpi_pre_replace_' + formatSecKey_(now) + '.json';
      backupFolder.createFile(nameR, rawContent, MimeType.PLAIN_TEXT);
      pruneBackups_(backupFolder, 'kpi_pre_replace_', 20);
      return;
    }

    var hourKey = formatHourKey_(now);
    if (props.getProperty('LAST_BACKUP_HOUR') === hourKey) return;

    var nameH = 'kpi_' + hourKey + '.json';
    if (!backupFolder.getFilesByName(nameH).hasNext()) {
      backupFolder.createFile(nameH, rawContent, MimeType.PLAIN_TEXT);
      pruneBackups_(backupFolder, 'kpi_20', 72);
    }
    props.setProperty('LAST_BACKUP_HOUR', hourKey);
  } catch (_) {
    // Không chặn lưu dữ liệu chính nếu tạo backup phụ gặp lỗi tạm thời
  }
}

function pruneBackups_(folder, prefix, maxKeep) {
  var list = [];
  var iter = folder.getFiles();
  while (iter.hasNext()) {
    var f = iter.next();
    var n = f.getName();
    if (n.indexOf(prefix) === 0 && n.slice(-5) === '.json') {
      list.push({ name: n, file: f });
    }
  }
  if (list.length <= maxKeep) return;
  list.sort(function (a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
  var toRemove = list.slice(0, list.length - maxKeep);
  for (var i = 0; i < toRemove.length; i++) {
    try { toRemove[i].file.setTrashed(true); } catch (_) {}
  }
}

function countBackups_(props) {
  try {
    var id = props.getProperty('BACKUP_FOLDER_ID');
    if (!id) return 0;
    var folder = DriveApp.getFolderById(id);
    if (folder.isTrashed()) return 0;
    var c = 0;
    var it = folder.getFiles();
    while (it.hasNext()) { it.next(); c++; }
    return c;
  } catch (_) {
    return 0;
  }
}

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  if (!checkSecret_(params.secret)) {
    return jsonOut_({ ok: false, error: 'Sai mã bảo mật (secret) khi kết nối Google Apps Script' });
  }

  var action = String(params.action || 'get').toLowerCase();
  var props = PropertiesService.getScriptProperties();

  // Polling siêu nhẹ đọc thẳng từ ScriptProperties (~100ms, không tốn đọc Drive)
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
      backups: countBackups_(props),
      folder: FOLDER_NAME,
      serverTime: nowMs_()
    });
  }

  // Mặc định: tải toàn bộ dữ liệu KPI từ Google Drive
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
    return jsonOut_({ ok: false, error: 'Sai mã bảo mật (secret) khi ghi dữ liệu lên Google Drive' });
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
      // 1) Kiểm soát xung đột đa người dùng (OCC)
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

      // 2) Chống xóa nhầm hàng loạt từ trình duyệt cũ/rỗng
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

    if (current.raw) {
      createBackup_(props, current.raw, isReplace);
    }

    var file = current.file || getStoreFile_(props, true);
    file.setContent(jsonStr);
    saveMetaCache_(props, newTs, Number(state.replaceAt) || 0, jsonStr.length);

    return jsonOut_({
      ok: true,
      bytes: jsonStr.length,
      updatedAt: newTs,
      serverTime: nowMs_()
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: 'Lỗi ghi Google Drive: ' + String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}
