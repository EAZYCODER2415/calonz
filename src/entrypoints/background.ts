export default defineBackground(() => {
  const enableSessionStorageForContentScripts = async () => {
    try {
      if (browser.storage?.session?.setAccessLevel) {
        await browser.storage.session.setAccessLevel({
          accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS',
        });
      }
    } catch (err) {
      console.warn('[Form2Cal] Could not set storage.session access level:', err);
    }
  };

  void enableSessionStorageForContentScripts();

  browser.runtime.onInstalled.addListener(() => {
    void enableSessionStorageForContentScripts();
  });

  browser.runtime.onStartup.addListener(() => {
    void enableSessionStorageForContentScripts();
  });
});
