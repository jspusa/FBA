(() => {
  const button = document.getElementById('openRestockSources');
  const status = document.getElementById('sourceOpenStatus');
  const fallbacks = document.getElementById('sourceFallbacks');

  function openSource(url) {
    let tab;
    try {
      // Keep the handle only long enough to detect popup blocking and detach the opener.
      tab = window.open('about:blank', '_blank');
      if (!tab) return false;
      tab.opener = null;
      tab.location.replace(url);
      return true;
    } catch {
      if (tab) tab.close();
      return false;
    }
  }

  button.addEventListener('click', event => {
    if (event.detail > 1) return;
    const inventory = new URL(document.querySelector('#inventoryCard .source-link').href);
    inventory.searchParams.delete('web');
    inventory.searchParams.set('download', '1');
    const sources = [
      ['開啟 Helium 10', document.querySelector('#heliumCard .source-link').href],
      ['下載 Tiffany 美國倉 Excel', inventory.href],
      ['開啟 Amazon Business Report', document.querySelector('#businessCard .source-link').href],
    ];

    fallbacks.replaceChildren();
    for (const [label, url] of sources) {
      if (openSource(url)) continue;
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'source-link';
      link.textContent = label;
      fallbacks.append(link);
    }
    status.textContent = fallbacks.childElementCount
      ? '瀏覽器未開啟以下來源，請逐一點選。'
      : '已開啟兩份報表並送出 Excel 下載要求。若 SharePoint 提示登入，請在該分頁登入。';
  });
})();
