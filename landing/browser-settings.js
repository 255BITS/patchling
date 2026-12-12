// Small preferences and the account key can work in memory on privacy-restricted pages.
// OAuth state must survive a redirect. Project saves need their own failure handling.
window.PatchlingSettings = (() => {
  const temporary = new Map();
  let accountRevision = 0;
  const accountKey = key => key === "pl_key";
  const pendingKey = key => key + ":pending-sign-in";
  const tabKey = key => pendingKey(key) + ":" + window.location.pathname;

  function changeAccount(key) {
    if (!accountKey(key)) return;
    accountRevision++;
    // An explicit choice also cancels tabs still at the provider.
    try { window.localStorage.removeItem(pendingKey(key)); } catch {}
  }
  const warn = (message = "Browser storage unavailable. Changes to keys and settings last only until reload.") => {
    const notice = document.getElementById("storage-alert");
    if (notice) notice.textContent = message;
  };

  window.addEventListener("storage", event => {
    try { if (event.storageArea && event.storageArea !== window.localStorage) return; }
    catch { return; }
    if (event.key === null || accountKey(event.key)) accountRevision++;
    if (event.key === null) temporary.clear();
    else temporary.delete(event.key);
  });

  return {
    get accountRevision() { return accountRevision; },
    // Only a random marker is shared. The OAuth state and verifier stay in
    // the originating tab. Signing out must win even if the key is null again.
    rememberSignIn(key) {
      const marker = window.crypto.randomUUID();
      try { window.sessionStorage.setItem(tabKey(key), marker); }
      catch { throw new Error("Allow session storage for sign-in or paste a key for this tab."); }
      try { window.localStorage.setItem(pendingKey(key), marker); }
      catch {
        // No shared key can be saved here. Use the in-page revision instead.
        window.sessionStorage.removeItem(tabKey(key));
      }
    },
    signInGuard(key) {
      const revision = accountRevision;
      let marker;
      try { marker = window.sessionStorage.getItem(tabKey(key)); } catch {}
      return {
        check: () => {
          let shared;
          if (marker) {
            try { shared = window.localStorage.getItem(pendingKey(key)); } catch {}
          }
          if (this.getItem(key)) throw new Error("Sign-in canceled. Kept the key saved in this or another tab.");
          if (revision !== accountRevision || (marker && marker !== shared)) {
            throw new Error("Sign-in canceled. The account changed in this or another tab.");
          }
        },
        finish() {
          if (!marker) return;
          try {
            if (window.sessionStorage.getItem(tabKey(key)) === marker) window.sessionStorage.removeItem(tabKey(key));
            if (window.localStorage.getItem(pendingKey(key)) === marker) window.localStorage.removeItem(pendingKey(key));
          } catch {}
        },
      };
    },
    getItem(key) {
      if (temporary.has(key)) return temporary.get(key);
      try { return window.localStorage.getItem(key); }
      catch { warn(); return null; }
    },
    setItem(key, value) {
      changeAccount(key);
      try {
        window.localStorage.setItem(key, value);
        temporary.delete(key);
      } catch {
        temporary.set(key, String(value));
        warn();
      }
    },
    removeItem(key) {
      changeAccount(key);
      try {
        window.localStorage.removeItem(key);
        temporary.delete(key);
      } catch {
        temporary.set(key, null);
        // A temporary key can mask a previously saved account.
        if (accountKey(key)) {
          warn("Signed out in this tab. Browser storage could not be cleared. Remove any saved key in site settings.");
        } else warn();
      }
    },
    isTemporary: key => temporary.has(key),
  };
})();
