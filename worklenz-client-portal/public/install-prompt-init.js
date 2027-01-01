(function () {
  window.__portalInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    window.__portalInstallPrompt = event;
  });
})();
