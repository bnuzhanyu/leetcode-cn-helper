chrome.action.onClicked.addListener(async () => {
  try {
    const session = await chrome.cookies.get({ url: 'https://leetcode.cn', name: 'LEETCODE_SESSION' });
    const csrf = await chrome.cookies.get({ url: 'https://leetcode.cn', name: 'csrftoken' });
    if (!session || !session.value) {
      chrome.action.setBadgeBackgroundColor({ color: '#f5222d' });
      chrome.action.setBadgeText({ text: '未登' });
      return;
    }
    const res = await fetch('http://127.0.0.1:27895/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: session.value, csrf: csrf ? csrf.value : '' }),
    });
    if (res.ok) {
      chrome.action.setBadgeBackgroundColor({ color: '#52c41a' });
      chrome.action.setBadgeText({ text: 'OK' });
      setTimeout(() => chrome.action.setBadgeText({ text: '' }), 3000);
    } else {
      throw new Error('bridge not listening');
    }
  } catch {
    chrome.action.setBadgeBackgroundColor({ color: '#fa8c16' });
    chrome.action.setBadgeText({ text: 'ERR' });
  }
});
