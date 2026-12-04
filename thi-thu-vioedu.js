// Trang /thi-thu-vioedu/: link có sẵn lớp (?lop=3 hoặc ?grade=3) thì vào thẳng trang chọn cấp thi của lớp đó, không phải chọn lớp.
(function () {
  var p = new URLSearchParams(location.search);
  var g = p.get('lop') || p.get('grade');
  if (g && /^[1-9]$/.test(g)) location.replace('/thi-thu-vioedu/lop-' + g + '/');
})();
