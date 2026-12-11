// CSP 是 script-src 'self'，内联脚本会被拦，所以下载页的取版本逻辑放这里
(async () => {
  const btn = document.getElementById("downloadBtn");
  const meta = document.getElementById("downloadMeta");
  const version = document.getElementById("versionText");
  const size = document.getElementById("sizeText");
  try {
    const response = await fetch("/downloads/latest.json", { cache: "no-store" });
    if (!response.ok) {
      meta.textContent = "Windows 64 位";
      return;
    }
    const data = await response.json();
    if (data.url) btn.href = data.url;
    if (data.version) version.textContent = data.version;
    if (Number(data.size) > 0) {
      const mb = (Number(data.size) / 1024 / 1024).toFixed(0);
      meta.textContent = `Windows 64 位 · 约 ${mb} MB`;
      size.textContent = `约 ${mb} MB`;
    } else {
      meta.textContent = "Windows 64 位";
    }
  } catch {
    meta.textContent = "Windows 64 位";
  }
})();
