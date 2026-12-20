/* GuestMint — ad loader. Adsterra site 6255153, existing key only.
   Exactly ONE Native unit per page (page-top slot, near the tool /
   first screen). No banner, no popunder, no Smartlink. Any other
   legacy slot markup removes itself immediately. Empty slots remove
   themselves. */
window.ADS_CONFIG = {
  slots: {
    "page-top": "<script async fetchpriority=\"high\" data-cfasync=\"false\" src=\"https://bauval.org/21/cc470ec0eafe3fce4872b046274c4878/invoke.js\"></script><div id=\"container-cc470ec0eafe3fce4872b046274c4878\"></div>"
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
      if (!fill(slot)) slot.remove(); /* legacy/unconfigured: no blank box */
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run);
  } else { run(); }
})();
