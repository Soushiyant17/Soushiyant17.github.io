/* TechLab interactions — adapted from the original Nexus navigation / HUD concept */
(function () {
  "use strict";
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var sections = Array.prototype.slice.call(document.querySelectorAll("main section[id], footer[id]"));
  var hudFill = document.getElementById("hudFill");
  var hudPct = document.getElementById("hudPct");
  var navUp = document.getElementById("navUp");
  var navDown = document.getElementById("navDown");
  var menuToggle = document.querySelector(".menu-toggle");
  var mainNav = document.querySelector(".main-nav");
  var ticking = false;

  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
  function currentIndex() {
    var marker = window.scrollY + window.innerHeight * 0.38;
    var found = 0;
    sections.forEach(function (section, i) {
      if (section.offsetTop <= marker) found = i;
    });
    return found;
  }
  function renderProgress() {
    var doc = document.documentElement;
    var max = Math.max(1, doc.scrollHeight - window.innerHeight);
    var p = clamp(window.scrollY / max, 0, 1);
    if (hudFill) hudFill.style.width = (p * 100) + "%";
    if (hudPct) hudPct.textContent = String(Math.round(p * 100)).padStart(3, "0") + "%";
    var index = currentIndex();
    if (navUp) navUp.disabled = index <= 0;
    if (navDown) navDown.disabled = index >= sections.length - 1;
    document.querySelectorAll(".main-nav a").forEach(function (link) {
      link.classList.toggle("active", link.getAttribute("href") === "#" + sections[index].id);
    });
    ticking = false;
  }
  function requestRender() {
    if (!ticking) {
      ticking = true;
      window.requestAnimationFrame(renderProgress);
    }
  }
  function goTo(index) {
    var target = sections[clamp(index, 0, sections.length - 1)];
    if (target) target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }
  window.addEventListener("scroll", requestRender, { passive: true });
  window.addEventListener("resize", requestRender);
  if (navUp) navUp.addEventListener("click", function () { goTo(currentIndex() - 1); });
  if (navDown) navDown.addEventListener("click", function () { goTo(currentIndex() + 1); });

  if (menuToggle && mainNav) {
    menuToggle.addEventListener("click", function () {
      var open = mainNav.classList.toggle("open");
      menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    mainNav.querySelectorAll("a").forEach(function (link) {
      link.addEventListener("click", function () {
        mainNav.classList.remove("open");
        menuToggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  /* Project controls navigate between project cards on narrow screens and focus cards on all screens. */
  var projectCards = Array.prototype.slice.call(document.querySelectorAll(".project-card"));
  var projectIndex = 0;
  function showProject(step) {
    if (!projectCards.length) return;
    projectIndex = clamp(projectIndex + step, 0, projectCards.length - 1);
    projectCards[projectIndex].scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "nearest", inline: "center" });
    projectCards[projectIndex].setAttribute("tabindex", "-1");
    projectCards[projectIndex].focus({ preventScroll: true });
  }
  var prev = document.querySelector(".project-prev");
  var next = document.querySelector(".project-next");
  if (prev) prev.addEventListener("click", function () { showProject(-1); });
  if (next) next.addEventListener("click", function () { showProject(1); });

  /* Add a small reveal motion while respecting reduced-motion preferences. */
  if ("IntersectionObserver" in window && !reduceMotion) {
    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12 });
    document.querySelectorAll(".info-panel,.research-tile,.division-card,.project-card,.publication-card,.award-grid article,.course-card,.team-card").forEach(function (el) {
      el.classList.add("reveal");
      observer.observe(el);
    });
  }
  requestRender();
})();