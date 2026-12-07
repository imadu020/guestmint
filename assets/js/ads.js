/* GuestMint — ad loader. Adsterra wired 5 Dec 2026 (site 6255153).
   page-top = 728x90 banner · page-bottom = 300x250 banner + Native banner
   (below content) · studio = 300x250 banner only (post-session studio
   screen; iframe only, no Native container, so it never duplicates the
   page-bottom container id on the home page).
   Home-page screens: lobby carries page-top, studio carries studio —
   the in-call screen carries no in-screen unit, so nothing ever sits
   near the recording controls. Empty slots remove themselves. */
window.ADS_CONFIG = {
  slots: {
    "page-top": "<script>atOptions={'key':'cc470ec0eafe3fce4872b046274c4878','format':'iframe','height':90,'width':728,'params':{}};</script><script data-cfasync=\"false\" src=\"https://bauval.org/22/cc470ec0eafe3fce4872b046274c4878/invoke.js\"></script>",
    "page-bottom": "<script>atOptions={'key':'cc470ec0eafe3fce4872b046274c4878','format':'iframe','height':250,'width':300,'params':{}};</script><script data-cfasync=\"false\" src=\"https://bauval.org/22/cc470ec0eafe3fce4872b046274c4878/invoke.js\"></script><script async fetchpriority=\"high\" data-cfasync=\"false\" src=\"https://bauval.org/21/cc470ec0eafe3fce4872b046274c4878/invoke.js\"></script><div id=\"container-cc470ec0eafe3fce4872b046274c4878\"></div>",
    "studio": "<script>atOptions={'key':'cc470ec0eafe3fce4872b046274c4878','format':'iframe','height':250,'width':300,'params':{}};</script><script data-cfasync=\"false\" src=\"https://bauval.org/22/cc470ec0eafe3fce4872b046274c4878/invoke.js\"></script>"
  }
};
(function () {
  var cfg = window.ADS_CONFIG || { slots: {} };
  function fill(slot) {
    var code = cfg.slots[slot.getAttribute("data-slot")];
    if (!code) return false;
    var label = document.createElement("div");
    label.className = "ad-label";
    label.textContent = "Advertisement";
    slot.appendChild(label);
    var box = document.createElement("div");
    box.innerHTML = code;
    slot.appendChild(box);
    /* Adsterra codes are script tags — re-run them so they execute */
    box.querySelectorAll("script").forEach(function (old) {
      var s = document.createElement("script");
      for (var i = 0; i < old.attributes.length; i++) {
        s.setAttribute(old.attributes[i].name, old.attributes[i].value);
      }
      s.textContent = old.textContent;
      old.replaceWith(s);
    });
    slot.classList.add("filled");
    return true;
  }
  function run() {
    document.querySelectorAll(".ad-slot[data-slot]").forEach(function (slot) {
      if (!fill(slot)) {
        /* No code yet: remove the empty slot so no blank box ever shows */
        setTimeout(function () { slot.remove(); }, 4500);
      }
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run);
  } else { run(); }
})();
