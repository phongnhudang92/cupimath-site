// Ô tra cứu điểm thi ở /tra-cuu-diem-thi/ và các trang con theo cuộc thi: gửi số điện thoại hoặc họ tên + ngày sinh tới dịch vụ
// "cupi-score-lookup" trên Cloud Run (workers/score-lookup), vẽ kết quả kèm lời chúc mừng và lời mời học trên web app.
// Dữ liệu trả về chỉ gắn bằng textContent, không dùng innerHTML.
(function () {
  // Thanh chọn cuộc thi cuộn ngang trên điện thoại: kéo chip trang đang xem vào giữa (không cuộn cả trang).
  var navList = document.querySelector('.lookup-nav ul');
  var navCurrent = navList && navList.querySelector('[aria-current]');
  if (navCurrent) {
    var gap = navCurrent.getBoundingClientRect().left - navList.getBoundingClientRect().left;
    navList.scrollLeft += gap - (navList.clientWidth - navCurrent.offsetWidth) / 2;
  }

  var form = document.getElementById('lookup-form');
  var out = document.getElementById('lookup-result');
  if (!form || !out) return;
  var btn = form.querySelector('.lookup-submit');
  var GREAT_RATIO = 0.8;   // từ 80% điểm tối đa: mốc huy chương Vàng thang quốc tế TIMO
  var NOT_PASSED = /không|chưa|trượt/i;   // mục Giải ghi "Không đạt"… thì động viên, không chúc mừng
  var SCROLL = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  var COOLDOWN_MS = 3000;   // chặn bấm liên tục: chờ giữa hai lần tra
  var REUSE_MS = 120000;    // tra lại đúng thông tin trong 2 phút thì dùng lại kết quả (bằng bộ đệm của server)
  // Chờ lâu thì báo dần cho phụ huynh: trang gốc ngày công bố điểm có lúc vài phút mới trả lời.
  var WAIT_NOTES = [
    [5000, 'Trang tra cứu của ban tổ chức đang có nhiều người truy cập nên phản hồi chậm. Bố mẹ vui lòng đợi thêm một chút nhé…'],
    [30000, 'Kết quả có thể mất vài phút mới về. Cú Pi Math lấy điểm trực tiếp từ trang tra cứu của ban tổ chức, '
      + 'nên khi trang này quá tải thì cần chờ lâu hơn. Bố mẹ vui lòng giữ nguyên trang, không cần tải lại nhé…']
  ];
  // Mọi lỗi (trang gốc quá tải, mất mạng, kết nối bị cắt…) → tự gọi lại sau khoảng nghỉ cho tới khi có kết quả,
  // trừ hết lượt trong ngày và thông tin sai (thử lại cũng vô ích). Nghỉ giữa các lần để không dội thêm tải cho trang gốc.
  var STOP_ERRORS = { CUPI_QUOTA: true, CUPI_BAD_REQUEST: true };
  var RETRY_MS = 15000;
  var RATE_RETRY_MS = 60000;
  var busy = false;
  var exam = null;   // kỳ thi của lượt tra đang hiện: lời mời, lời nhắn theo cuộc thi
  var last = { key: '', data: null, at: 0 };
  var baseTitle = document.title;

  var ERRORS = {
    CUPI_RATE: 'Bạn tra hơi nhanh. Đợi khoảng 1 phút rồi thử lại nhé.',
    CUPI_QUOTA: 'Mạng của bạn đã tra quá nhiều lượt hôm nay. Bạn thử lại vào ngày mai nhé.',
    CUPI_BAD_REQUEST: 'Thông tin chưa đúng định dạng. Kiểm tra lại số điện thoại hoặc họ tên, ngày sinh.',
    CUPI_SERVER: 'Hiện trang tra cứu của ban tổ chức đang quá tải nên chưa trả kết quả. Cú Pi Math chỉ hiển thị điểm '
      + 'lấy trực tiếp từ ban tổ chức, rất mong bố mẹ thông cảm và thử lại sau ít phút ạ.'
  };

  // Trình duyệt có thể giữ lựa chọn "Tra theo" khi tải lại / quay lại trang → đồng bộ cả lúc mở trang.
  function syncFields() {
    var by = form.querySelector('input[name=by]:checked').value;
    form.querySelectorAll('[data-by]').forEach(function (el) { el.hidden = el.getAttribute('data-by') !== by; });
  }
  form.querySelectorAll('input[name=by]').forEach(function (r) { r.addEventListener('change', syncFields); });
  // Kỳ thi có data-phone="0" (SEAMO) chỉ tra theo họ tên → ẩn lựa chọn số điện thoại.
  function syncExam() {
    var phoneOk = selectedExam().getAttribute('data-phone') !== '0';
    form.querySelector('[data-phone-only]').hidden = !phoneOk;
    if (!phoneOk) form.querySelector('input[name=by][value=name]').checked = true;
    syncFields();
  }
  function selectedExam() { return form.exam.options[form.exam.selectedIndex]; }
  form.exam.addEventListener('change', syncExam);
  syncExam();

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    form.querySelectorAll('[aria-invalid]').forEach(function (i) { i.removeAttribute('aria-invalid'); });
    var by = form.querySelector('input[name=by]:checked').value;
    var payload = { exam: form.exam.value, by: by };
    exam = { key: form.exam.value, label: selectedExam().textContent, phone: selectedExam().getAttribute('data-phone') !== '0' };
    var bad = by === 'phone' ? fillPhone(payload) : fillName(payload);
    if (!bad) return submit(payload);
    bad.input.setAttribute('aria-invalid', 'true');
    showMessage(bad.text, 'warn');
    bad.input.focus();
  });

  // Trả về { input, text } khi sai, null khi đúng (và điền vào payload).
  function fillPhone(p) {
    var d = form.phone.value.replace(/[\s.\-()]/g, '').replace(/^\+?84(?=\d{9}$)/, '0');
    if (!/^0\d{9}$/.test(d)) return { input: form.phone, text: 'Số điện thoại cần đủ 10 chữ số, VD: 0912 345 678.' };
    p.phone = d;
    return null;
  }

  function fillName(p) {
    var name = form.name.value.trim().replace(/\s+/g, ' ');
    if (name.split(' ').length < 2) return { input: form.name, text: 'Nhập đầy đủ họ và tên có dấu của con, VD: Nguyễn Minh An.' };
    if (!/^\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4}$/.test(form.birthday.value.trim())) {
      return { input: form.birthday, text: 'Ngày sinh nhập theo dạng ngày/tháng/năm, VD: 05/09/2017.' };
    }
    p.name = name;
    p.birthday = form.birthday.value.trim();
    return null;
  }

  // Tra lại đúng thông tin vừa tra → dùng lại kết quả, không gửi thêm request.
  function submit(payload) {
    var key = JSON.stringify(payload);
    if (key === last.key && last.data && Date.now() - last.at < REUSE_MS) return render(last.data, payload.by);
    var wait = last.at + COOLDOWN_MS - Date.now();
    if (wait > 0) return showMessage('Đợi ' + Math.ceil(wait / 1000) + ' giây rồi tra tiếp nhé.', 'info', true);
    payload.hp = form.hp ? form.hp.value : '';   // ô bẫy bot, người thật để trống
    lookup(payload, key);
  }

  function render(data, by) {
    if (data.status === 'found') return showFound(data.candidates);
    if (data.status === 'not_found') return showNotFound(by);
    showMessage(ERRORS[data.error] || ERRORS.CUPI_SERVER, 'warn', true);
  }

  // 0 = dừng (đã có kết quả, hết lượt, sai thông tin); còn lại là số ms nghỉ trước khi thử lại.
  function retryPause(data) {
    if (data.status || STOP_ERRORS[data.error]) return 0;
    if (data.error === 'CUPI_RATE') return RATE_RETRY_MS;
    return RETRY_MS;
  }

  function waitedText(started) {
    var min = Math.floor((Date.now() - started) / 60000);
    return min < 1 ? 'chưa tới 1 phút' : 'khoảng ' + min + ' phút';
  }

  function retryText(attempt, started, pause, error) {
    var why = error === 'NETWORK' ? 'Mạng đang chập chờn nên chưa gửi được yêu cầu.'
      : 'Trang tra cứu của ban tổ chức đang quá tải nên chưa trả kết quả.';
    return why + ' Cú Pi đang tự thử lại cho bố mẹ (lần '
      + attempt + ', đã chờ ' + waitedText(started) + (pause ? ', thử tiếp sau ' + Math.round(pause / 1000) + ' giây' : '')
      + '). Bố mẹ cứ để nguyên trang này, có kết quả sẽ hiện ngay ạ.';
  }

  // Giữ nút bấm được focus (aria-disabled thay vì disabled) để người dùng bàn phím không mất vị trí.
  function lookup(payload, key) {
    var started = Date.now();
    var attempt = 0;
    var timers = [];
    var ctrl = null;
    var stopped = false;
    busy = true;
    btn.setAttribute('aria-disabled', 'true');
    btn.textContent = 'Đang tra cứu…';

    function clear() { timers.forEach(clearTimeout); timers = []; }
    function finish() { clear(); busy = false; btn.removeAttribute('aria-disabled'); btn.textContent = 'Xem điểm'; }
    function stop() {
      stopped = true;
      if (ctrl) ctrl.abort();
      finish();
      showMessage('Đã dừng tra cứu. Bố mẹ bấm Xem điểm để tra lại khi cần nhé.', 'info', true);
    }
    function wait(text) { showWaiting(text, stop); }

    function tryOnce() {
      attempt += 1;
      if (attempt === 1) {
        wait('Đang hỏi trang tra cứu của ban tổ chức…');
        timers = WAIT_NOTES.map(function (n) { return setTimeout(function () { wait(n[1]); }, n[0]); });
      } else {
        wait(retryText(attempt, started));
      }
      ctrl = window.AbortController ? new AbortController() : null;
      fetch(form.getAttribute('data-api'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined
      })
        .then(function (res) { return res.json().catch(function () { return { error: 'CUPI_SERVER' }; }); },
              function () { return { error: 'NETWORK' }; })
        .then(function (data) {
          if (stopped) return;
          clear();
          var pause = retryPause(data);
          if (pause) {
            wait(retryText(attempt + 1, started, pause, data.error));
            timers.push(setTimeout(tryOnce, pause));
            return;
          }
          finish();
          last = { key: data.status ? key : '', data: data.status ? data : null, at: Date.now() };
          render(data, payload.by);
          if (data.status && document.hidden) document.title = '✓ Đã có kết quả · ' + baseTitle;
        });
    }
    tryOnce();
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) document.title = baseTitle;
  });

  // ---------- vẽ kết quả ----------
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function showMessage(text, kind, focus) {
    var msg = el('p', 'lookup-msg lookup-msg-' + kind, text);
    out.replaceChildren(msg);
    if (focus) focusOn(msg);
  }

  // Thông báo đang chờ kèm nút Dừng nhỏ.
  function showWaiting(text, onStop) {
    var box = el('div', 'lookup-msg lookup-msg-info lookup-waiting');
    var stopBtn = el('button', 'lookup-stop', 'Dừng tra cứu');
    stopBtn.type = 'button';
    stopBtn.addEventListener('click', onStop);
    box.append(el('p', null, text), stopBtn);
    out.replaceChildren(box, promo());
  }

  // Trong lúc chờ điểm (có khi vài phút): giới thiệu Cú Pi Math + vài tính năng nổi bật + nút học thử.
  var PROMO_FEATURES = [
    ['Bài giảng từng dạng toán', 'từ mầm non đến lớp 9, có video cô giáo và Cú Pi giảng từng bước'],
    ['Đề thi thử Toán quốc tế', 'TIMO, HKIMO, FMO, Kangaroo, SEAMO… bấm giờ như thi thật, có lời giải từng câu'],
    ['Đấu trường và phần thưởng', 'cùng bạn bè đánh boss, nuôi Cú Pi, giữ nhịp học mỗi ngày'],
    ['Phụ huynh theo dõi tiến độ', 'biết con mạnh yếu ở dạng nào để ôn đúng chỗ']
  ];
  function promo() {
    var box = el('aside', 'lookup-promo');
    var head = el('div', 'lookup-promo-head');
    head.append(
      el('h3', null, 'Trong lúc chờ điểm, bố mẹ làm quen với Cú Pi Math nhé'),
      el('p', null, 'Cú Pi Math là app học toán tư duy và luyện thi Toán quốc tế cho bé từ mầm non đến lớp 9, dạy bằng tiếng Việt, '
        + 'chạy trên điện thoại và máy tính.'));
    var list = el('ul', 'lookup-promo-list');
    PROMO_FEATURES.forEach(function (f) {
      var li = el('li');
      li.append(el('b', null, f[0]), document.createTextNode(': ' + f[1]));
      list.append(li);
    });
    var a = el('a', 'btn', 'Học thử ngay');
    a.href = '/app/';
    a.setAttribute('data-track', 'tra-cuu-cho');
    box.append(head, list, a);
    return box;
  }

  function focusOn(node) {
    node.setAttribute('tabindex', '-1');
    node.focus({ preventScroll: true });
    node.scrollIntoView({ behavior: SCROLL, block: 'start' });
  }

  // "NGUYỄN MINH AN" → "An": gọi con bằng tên trong lời chúc.
  function callName(full) {
    var word = String(full || '').trim().split(/\s+/).pop().toLocaleLowerCase('vi');
    return word ? word.charAt(0).toLocaleUpperCase('vi') + word.slice(1) : 'con';
  }

  // "84 / 100" hoặc "84" → { value: '84', max: '100' }; dạng lạ thì giữ nguyên chữ.
  function splitScore(raw) {
    var m = String(raw).match(/^\s*(\d+(?:[.,]\d+)?)\s*(?:\/\s*(\d+))?\s*$/);
    if (!m) return { value: raw, max: '', num: NaN };
    var num = Number(m[1].replace(',', '.'));
    // không ghi thang: mặc định /100, trừ điểm lớn hơn 100 (thang khác, như HKIMO vòng quốc tế) thì để nguyên
    return { value: m[1], max: m[2] || (num <= 100 ? '100' : ''), num: num };
  }

  function notPassed(c) { return !!c.award && NOT_PASSED.test(c.award); }
  // đã có kết quả: có điểm, hoặc có giải (SEAMO chỉ công bố thành tích, không công bố điểm)
  function hasResult(c) { return !!(c.score || c.award); }

  function cheer(c) {
    var who = callName(c.name);
    var s = c.score ? splitScore(c.score) : null;
    if (notPassed(c)) return who + ' đã cố gắng hết mình rồi. Mỗi kỳ thi là một bài học, lần sau mình làm tốt hơn nhé!';
    if (c.award) return 'Chúc mừng ' + who + ' đạt kết quả: ' + c.award + '! Cả nhà tự hào lắm đó.';
    if (s && s.num >= GREAT_RATIO * Number(s.max)) return 'Chúc mừng ' + who + ' đạt ' + s.value + ' điểm, một kết quả thật xuất sắc!';
    if (s) return 'Chúc mừng ' + who + ' đã hoàn thành bài thi với ' + s.value + ' điểm. Mỗi kỳ thi là một bước tiến!';
    return 'Ban tổ chức chưa cập nhật điểm của ' + who + '. Bố mẹ quay lại sau vài giờ nhé.';
  }

  // Link mở thẳng đề thi thử trong app (khách làm thử vài câu rồi mới cần tài khoản), chỉ khi có đề học thử
  // cho đúng cuộc thi + lớp; vòng sau nếu có (TIMO vòng quốc gia), không thì vòng đầu. Không có thì null.
  function appExamHref(g) {
    var code = exam.key.split('-')[0];
    var info = PRACTICE[code];
    if (!info || g === null || /-vqt$/.test(exam.key)) return null;
    var nxt = info.next && info.next.app && info.next.app.indexOf(g) >= 0 ? info.next.round : null;
    var round = nxt || (info.app && info.app[String(g)]) || null;
    return round ? '/app/quiz?mode=exam&grade=' + g + '&round=' + round + '&contest=' + code + '&src=seo' : null;
  }

  // Lời mời nhỏ cuối thẻ, theo kết quả của từng bé.
  function nudge(c) {
    var who = callName(c.name);
    var text = notPassed(c) ? 'Cùng Cú Pi ôn lại cho ' + who + ' để lần sau tốt hơn'
      : hasResult(c) ? (isTimo() ? 'Luyện đề vòng quốc tế cho ' : 'Luyện đề vòng tiếp theo cho ') + who
      : 'Cho ' + who + ' luyện đề trong lúc chờ điểm';
    var a = el('a', 'lookup-nudge', text);
    a.href = appExamHref(gradeOf(c.grade)) || '/app/';
    a.setAttribute('data-track', 'tra-cuu-the');
    return a;
  }

  function row(dl, label, value) {
    if (!value) return;
    dl.append(el('dt', null, label), el('dd', null, value));
  }

  // SEAMO / ASMO: nút tải giấy chứng nhận như trang gốc (server chỉ gửi link Google Drive)
  function certButton(c) {
    if (!c.cert || !/^https:\/\/(drive|docs)\.google\.com\//.test(c.cert)) return null;
    var a = el('a', 'btn btn-sm btn-ghost', 'Tải giấy chứng nhận');
    a.href = c.cert;
    a.target = '_blank';
    a.rel = 'noopener';
    a.style.justifySelf = 'start';
    a.setAttribute('data-track', 'tra-cuu-chung-nhan');
    return a;
  }

  function card(c) {
    var art = el('article', 'lookup-card' + (hasResult(c) ? ' has-score' : ''));
    var head = el('header', 'lookup-card-head');
    head.append(el('h3', null, c.name));
    if (c.sbd) head.append(el('span', 'lookup-sbd', 'SBD ' + c.sbd));   // SEAMO có thể không trả số báo danh
    var score = el('div', 'lookup-score');
    if (c.score) {
      var s = splitScore(c.score);
      score.append(el('b', null, s.value), el('small', null, s.max ? '/' + s.max + ' điểm' : 'điểm'));
    } else if (!c.award) {
      score.append(el('span', 'pill pill-warn', 'Chưa có điểm'));
    }
    if (c.award) score.append(el('span', 'pill lookup-award', c.award));
    var cert = certButton(c);
    var dl = el('dl', 'lookup-info');
    row(dl, 'Khối', c.grade);
    row(dl, 'Trường', c.school);
    row(dl, isRice() ? 'Môn thi' : 'Vòng thi', c.round);
    row(dl, 'Tỉnh thành', c.province);
    art.append(head, score, el('p', 'lookup-cheer', cheer(c)));
    if (cert) art.append(cert);
    art.append(dl, nudge(c));
    return art;
  }

  function isTimo() { return /^timo-/.test(exam.key); }
  // SEAMO, ASMO (nền tảng RICE): ô "vòng" là môn thi
  function isRice() { return /^(seamo|asmo)-/.test(exam.key); }

  function invite(hasScore) {
    var box = el('aside', 'cta-box lookup-cta');
    var text = el('div');
    var round = isTimo() ? 'vòng quốc tế và các kì thi sắp tới' : 'vòng tiếp theo';
    text.append(
      el('h2', null, hasScore ? 'Tiếp đà cho ' + round : 'Trong lúc chờ điểm, ôn trước ' + round),
      el('p', null, isTimo()
        ? 'Đề TIMO vòng quốc gia và quốc tế bằng tiếng Anh, chỉ ghi đáp số. Trên Cú Pi Math, con luyện đề thi thử '
          + 'đúng cấu trúc, có chú thích tiếng Việt và lời giải từng câu, cùng nhiều cuộc thi khác như HKIMO, FMO, Kangaroo, SEAMO.'
        : 'Trên Cú Pi Math, con luyện đề thi thử ' + exam.label.replace(/\s*\d{4}(-\d{4})?.*$/, '')
          + ' và nhiều cuộc thi Toán quốc tế khác đúng cấu trúc, chấm điểm và có lời giải từng câu.'),
      el('p', null, 'Muốn con học toán tư duy đều đặn? Cú Pi có bài giảng từng dạng toán từ mầm non đến lớp 9, '
        + 'bố mẹ theo dõi được tiến độ của con.'));
    var a = el('a', 'btn', 'Tạo tài khoản học cho con');
    a.href = '/app/';
    a.setAttribute('data-track', 'tra-cuu-ket-qua');
    box.append(text, a);
    return box;
  }

  // Bản đồ trang đề thi thử do build sinh (data-practice trên form): { timo: { name, base, grades, next: { base, grades, label } } }.
  var PRACTICE = {};
  try { PRACTICE = JSON.parse(form.getAttribute('data-practice') || '{}'); } catch (err) { PRACTICE = {}; }

  // "Lớp 3" / "3" / "Mầm non" / "Kindergarten" → 0..9; không đoán được thì null.
  function gradeOf(raw) {
    var t = String(raw || '');
    if (/mầm non|kindergarten/i.test(t)) return 0;
    var m = t.match(/(?:^|\D)([1-9])(?:\D|$)/);
    return m ? Number(m[1]) : null;
  }

  // Lớp chung của mọi bé trong kết quả (khác nhau hoặc không rõ thì null → dẫn về trang tổng hợp của kỳ thi).
  function commonGrade(list) {
    var gs = list.map(function (c) { return gradeOf(c.grade); });
    return gs.length && gs[0] !== null && gs.every(function (g) { return g === gs[0]; }) ? gs[0] : null;
  }

  function gradeSlug(g) { return g === 0 ? 'mam-non' : 'lop-' + g; }

  // Lời mời làm thử đề đúng kỳ thi và lớp: vòng sau nếu có trang đề (TIMO vòng quốc gia), không thì đề vòng đầu, không có lớp thì trang tổng hợp.
  function practice(list) {
    var info = PRACTICE[exam.key.split('-')[0]];
    if (!info) return null;
    var g = /-vqt$/.test(exam.key) ? null : commonGrade(list);
    var nxt = info.next && g !== null && info.next.grades.indexOf(g) >= 0 ? info.next : null;
    var href = info.base;
    if (nxt) href = nxt.base + gradeSlug(g) + '/';
    else if (g !== null && info.grades.indexOf(g) >= 0) href = info.base + gradeSlug(g) + '/';
    var where = g !== null && (nxt || href !== info.base) ? ' ' + (g === 0 ? 'mầm non' : 'lớp ' + g) : '';
    var box = el('aside', 'cta-box lookup-practice');
    var text = el('div');
    text.append(
      el('h2', null, where ? 'Làm thử đề ' + info.name + where : 'Đề thi thử ' + info.name + ' có đáp án'),
      el('p', null, 'Đề do Cú Pi Math biên soạn theo cấu trúc đã công bố, có đáp án và lời giải từng câu, xem miễn phí.'));
    var app = where ? appExamHref(g) : null;
    var a = el('a', 'btn', app ? 'Cho con làm thử ngay' : where ? 'Xem đề ' + info.name + where : 'Xem đề thi thử ' + info.name);
    a.href = app || href;
    a.setAttribute('data-track', 'tra-cuu-de');
    box.append(text, a);
    return box;
  }

  function showFound(list) {
    var hasScore = list.some(hasResult);
    // cùng 1 SBD nhiều thẻ = 1 bé thi nhiều môn (ASMO), không phải nhiều thí sinh
    var oneKid = list.length > 1 && list.every(function (c) { return c.sbd && c.sbd === list[0].sbd && c.name === list[0].name; });
    var title = el('h2', 'lookup-result-title', oneKid ? 'Kết quả của con · ' + list.length + ' môn'
      : list.length > 1 ? 'Tìm thấy ' + list.length + ' thí sinh' : 'Kết quả của con');
    var cards = el('div', 'lookup-cards');
    list.forEach(function (c) { cards.append(card(c)); });
    var practiceBox = practice(list);
    out.replaceChildren.apply(out, [title, cards].concat(practiceBox ? [practiceBox] : [], [invite(hasScore)]));
    focusOn(title);
  }

  function showNotFound(by) {
    var tips = by === 'phone'
      ? 'Không tìm thấy thí sinh với số điện thoại này. Nếu con thi qua trường hoặc trung tâm, số đăng ký có thể là số của giáo viên. '
        + 'Bạn thử tra theo họ tên và ngày sinh nhé.'
      : 'Không tìm thấy thí sinh. Kiểm tra họ tên có đủ dấu và ngày sinh dạng ngày/tháng/năm'
        + (exam.phone ? ', hoặc thử tra theo số điện thoại đăng ký.' : ', đúng như lúc đăng ký thi.');
    showMessage(tips, 'warn', true);
  }
})();
