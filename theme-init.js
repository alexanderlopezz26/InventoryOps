(() => {
  try {
    const saved = localStorage.getItem('inventoryops-theme');
    if (saved === 'light' || saved === 'dark' || saved === 'auto') {
      document.documentElement.dataset.theme = saved;
    }
  } catch {}
})();
