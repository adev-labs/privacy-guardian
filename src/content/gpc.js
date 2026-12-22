// Exposes the Global Privacy Control signal to page scripts. The matching
// Sec-GPC request header is set by a declarativeNetRequest rule. Chromium
// ships the property itself, returning false unless GPC is turned on.
(() => {
  if (navigator.globalPrivacyControl === true) return;
  Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
    get: function globalPrivacyControl() { return true; },
    configurable: true,
    enumerable: true,
  });
})();
