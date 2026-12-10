(() => {
  const strip = () => {
    document.querySelectorAll("meta[http-equiv]").forEach((meta) => {
      const equiv = (meta.getAttribute("http-equiv") || "").toLowerCase();
      if (equiv === "content-security-policy" || equiv === "content-security-policy-report-only" || equiv === "x-content-security-policy") {
        meta.remove();
      }
    });
  };
  strip();
  try {
    new MutationObserver(strip).observe(document, { childList: true, subtree: true });
  } catch (e) {
    document.addEventListener("DOMContentLoaded", strip, { once: true });
  }
})();
