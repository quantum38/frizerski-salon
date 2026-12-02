const menuButton = document.querySelector(".nav-toggle");
const navigation = document.querySelector(".main-nav");

function setMenu(open) {
  navigation.classList.toggle("is-open", open);
  menuButton.setAttribute("aria-expanded", String(open));
  menuButton.setAttribute("aria-label", open ? "Zatvori meni" : "Otvori meni");
}

document.documentElement.classList.add("menu-ready");
menuButton.hidden = false;
menuButton.addEventListener("click", () => {
  setMenu(menuButton.getAttribute("aria-expanded") === "false");
});
navigation.addEventListener("click", (event) => {
  if (event.target.closest("a")) setMenu(false);
});
document.querySelector(".button--nav").addEventListener("click", () => setMenu(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menuButton.getAttribute("aria-expanded") === "true") {
    setMenu(false);
    menuButton.focus();
  }
});
matchMedia("(max-width: 680px)").addEventListener("change", () => setMenu(false));

const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const compactHero = matchMedia("(max-width: 720px)");
const hero = document.querySelector(".hero");
const heroStage = hero.querySelector(".hero-stage");
const heroLayout = hero.querySelector(".hero-layout");
const heroName = hero.querySelector(".hero-name");
const heroPole = hero.querySelector(".hero-pole");
const heroInfo = hero.querySelector(".hero-info");
const heroStop = hero.querySelector(".hero-stop");
const clampProgress = value => Math.max(0, Math.min(1, value));
let heroGeometry;
let heroFrame;

function paintHero() {
  heroFrame = undefined;
  if (!heroGeometry) return;

  const { start, length } = heroGeometry;
  const progress = clampProgress((scrollY - start) / length);
  if (progress === heroGeometry.progress) return;
  heroGeometry.progress = progress;
  const movement = progress * progress * (3 - 2 * progress);
  const info = clampProgress((progress - .55) / .40);
  const style = hero.style;
  style.setProperty("--hero-movement", movement);
  style.setProperty("--info-opacity", info);
  style.setProperty("--hint-opacity", clampProgress((.70 - progress) / .31));
  hero.classList.toggle("hero--info-active", info >= .7);
}

function measureHero() {
  if (!hero.classList.contains("hero--scroll")) return;
  const compact = compactHero.matches;
  const stickyTop = Number.parseFloat(getComputedStyle(heroStage).top);
  const visibleHeight = Math.min(heroLayout.clientHeight, window.innerHeight - stickyTop);
  const nameWidth = heroName.offsetWidth;
  const poleWidth = heroPole.offsetWidth;
  const gap = compact ? 12 : 32;
  const desiredNameScale = compact ? 1.61 : 1.83;
  const desiredPoleScale = compact ? 1.16 : 1.12;
  const startWidth = heroLayout.clientWidth - gap - (compact ? 24 : 0);
  const fit = Math.min(1, startWidth / (nameWidth * desiredNameScale + poleWidth * desiredPoleScale));
  const nameScale = desiredNameScale * fit;
  const poleScale = desiredPoleScale * fit;
  const nameStart = (heroLayout.clientWidth - nameWidth * nameScale - gap - poleWidth * poleScale) / 2;
  const poleStart = nameStart + nameWidth * nameScale + gap;
  const centerY = visibleHeight * .47;
  const style = hero.style;
  style.setProperty("--name-x", `${nameStart + (nameWidth * (nameScale - 1)) / 2 - heroName.offsetLeft}px`);
  style.setProperty("--name-y", `${centerY - heroName.offsetTop - heroName.offsetHeight / 2}px`);
  style.setProperty("--name-enlarge", nameScale - 1);
  style.setProperty("--pole-x", `${poleStart + (poleWidth * (poleScale - 1)) / 2 - heroPole.offsetLeft}px`);
  style.setProperty("--pole-y", `${centerY - heroPole.offsetTop - heroPole.offsetHeight / 2}px`);
  style.setProperty("--pole-enlarge", poleScale - 1);
  heroGeometry = {
    start: hero.getBoundingClientRect().top + scrollY - stickyTop,
    length: Math.max(1, (hero.clientHeight - heroStage.clientHeight) * .92),
  };
  paintHero();
}

function setHeroMotion() {
  const enabled = !motionPreference.matches;
  hero.classList.toggle("hero--scroll", enabled);
  if (enabled) {
    heroInfo.removeAttribute("id");
    heroStop.id = "studio";
    measureHero();
  } else {
    heroStop.removeAttribute("id");
    heroInfo.id = "studio";
    heroGeometry = undefined;
  }
}

setHeroMotion();
motionPreference.addEventListener("change", setHeroMotion);
window.addEventListener("resize", measureHero);
window.addEventListener("scroll", () => {
  if (heroGeometry && !heroFrame) heroFrame = requestAnimationFrame(paintHero);
}, { passive: true });
document.fonts.ready.then(measureHero);
if (location.hash === "#studio" && heroGeometry) {
  requestAnimationFrame(() => heroStop.scrollIntoView({ behavior: "instant" }));
}

heroInfo.addEventListener("focusin", () => {
  if (heroGeometry && !hero.classList.contains("hero--info-active")) {
    heroStop.scrollIntoView({ behavior: "instant" });
  }
});

if (!motionPreference.matches) {
  document.documentElement.classList.add("motion-ready");

  if ("IntersectionObserver" in window) {
    const revealObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.replace("reveal-pending", "reveal-visible");
        revealObserver.unobserve(entry.target);
      }
    }, { threshold: .09 });

    for (const element of document.querySelectorAll("[data-reveal]")) {
      if (element.getBoundingClientRect().top < innerHeight) continue;
      element.classList.add("reveal-pending");
      revealObserver.observe(element);
    }
  }
}
