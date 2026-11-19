/* JS de la galería (no de las animaciones): «Repetir», arranque al entrar en pantalla y lupa de favicon. */
(function () {
  var root = document.documentElement;
  root.classList.add('js');
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var piezas = Array.prototype.slice.call(document.querySelectorAll('[data-anim]'));

  function play(el) {
    el.classList.remove('play');
    void el.offsetWidth; // fuerza el reflow: al volver a poner la clase, la animación arranca de cero
    el.classList.add('seen', 'play');
  }

  if (reduce || !('IntersectionObserver' in window)) {
    piezas.forEach(function (el) { el.classList.add('seen', 'play'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        play(e.target);
        io.unobserve(e.target);
      });
    }, { threshold: 0.35 });
    piezas.forEach(function (el) { io.observe(el); });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-rep]');
    if (!b) return;
    var pieza = b.closest('[data-anim]');
    if (pieza) play(pieza);
  });

  // Lupa de favicon: cada isotipo rasterizado a 16 y 32 px reales y ampliado sin suavizar.
  var MARKS = window.__LAB1_MARKS__ || {};
  Array.prototype.forEach.call(document.querySelectorAll('canvas[data-mark]'), function (cv) {
    var svg = MARKS[cv.getAttribute('data-mark')];
    var n = parseInt(cv.getAttribute('data-px'), 10);
    if (!svg || !n) return;
    cv.width = n; cv.height = n;
    var img = new Image();
    img.onload = function () {
      var ctx = cv.getContext('2d');
      ctx.clearRect(0, 0, n, n);
      ctx.drawImage(img, 0, 0, n, n);
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
})();
