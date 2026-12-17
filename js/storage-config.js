/* =========================================================
   KPI 2027 – Khối IID : Cấu hình Kho lưu trữ dữ liệu bên ngoài
   ---------------------------------------------------------
   Dành cho Hosting tĩnh (Plesk không bật được PHP).
   Hỗ trợ 2 kho lưu trữ vĩnh viễn miễn phí:
     1. 'gas'      : Google Apps Script + Google Drive (Khuyên dùng — miễn phí 100%, lưu thẳng file + backup vào Google Drive của bạn).
     2. 'firebase' : Firebase Realtime Database (Miễn phí, tốc độ ~150ms, không cần tạo script).
     3. 'php'      : Máy chủ PHP nội bộ (api.php) nếu sau này chuyển sang hosting có PHP.
   ========================================================= */
window.KPI_STORAGE_CONFIG = {
  // Chế độ mặc định: 'gas' (Google Apps Script) | 'firebase' (Firebase Realtime DB) | 'php' (api.php)
  mode: 'gas',

  // --- CÁCH 1 (Khuyên dùng): Google Apps Script + Google Drive ---
  // Dán Web App URL sau khi Deploy file google-apps-script/Code.gs
  // Ví dụ: 'https://script.google.com/macros/s/AKfycbxxxxxxxxxxxxxxxxx/exec'
  gasUrl: '',
  // (Tùy chọn) Chuỗi bí mật khớp với SHARED_SECRET trong Code.gs (để rỗng nếu không dùng)
  gasSecret: '',

  // --- CÁCH 2 (Thay thế): Firebase Realtime Database ---
  // Nếu dùng Firebase, đổi mode ở trên thành 'firebase' và dán URL Database vào đây:
  // Ví dụ: 'https://kpi-iid-2027-default-rtdb.asia-southeast1.firebasedatabase.app'
  firebaseUrl: '',
  // (Tùy chọn) Database secret / auth token nếu bạn bật rule bảo vệ
  firebaseAuth: ''
};
