// Graffiti — Page Marker: background service worker.
// Injects the drawing overlay into the active tab when the toolbar icon
// (or the keyboard shortcut) is invoked. The content script itself decides
// whether to initialize or toggle the overlay.

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;

  // Cannot draw on chrome:// pages, the Web Store, PDF viewer, etc.
  if (!/^https?:\/\//.test(tab.url || "") && !/^file:\/\//.test(tab.url || "")) {
    console.warn("Graffiti: this page type does not support drawing overlays.");
    return;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
  } catch (err) {
    console.warn("Graffiti: unable to activate on this page.", err);
  }
});
