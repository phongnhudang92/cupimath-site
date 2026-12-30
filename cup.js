// Trang /cup-cu-pi/: link có mã giới thiệu (?ref=K7M2QX) thì nút đăng ký mang mã vào app (tạo tài khoản xong về thẳng trang Cúp), và lời rủ gửi tiếp vẫn giữ mã đó.
(function () {
  var ref = (new URLSearchParams(location.search).get('ref') || '').toUpperCase();
  if (!/^[A-Z2-9]{6}$/.test(ref)) ref = '';
  if (ref) {
    document.querySelectorAll('a[data-track="cup_register"]').forEach(function (a) { a.href = '/app/cup?from=link&ref=' + ref; });
  }
  var btn = document.querySelector('[data-cup-share]');
  if (!btn || !(navigator.share || navigator.clipboard)) return;
  var url = location.origin + location.pathname + (ref ? '?ref=' + ref : '');
  var label = btn.textContent, text = btn.getAttribute('data-cup-share') + ' ' + url;
  btn.hidden = false;
  btn.addEventListener('click', function () {
    // điện thoại mở bảng chia sẻ (Zalo, Messenger…); máy tính thì chép sẵn lời rủ
    if (navigator.share) { navigator.share({ text: text }).catch(function () {}); return; }
    navigator.clipboard.writeText(text).then(function () {
      btn.textContent = 'Đã chép, dán vào nhóm lớp nhé';
      setTimeout(function () { btn.textContent = label; }, 4000);
    }).catch(function () {});
  });
})();
