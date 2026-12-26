(() => {
  try {
    const saved = localStorage.getItem('inventoryops-theme');
    if (saved === 'light' || saved === 'dark' || saved === 'auto') {
      document.documentElement.dataset.theme = saved;
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute('content', saved === 'auto' ? 'light dark' : saved);
    }
  } catch {}
})();
