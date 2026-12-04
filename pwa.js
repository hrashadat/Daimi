(function () {
  const INSTALL_DISMISSED_KEY = 'daimi_pwa_install_dismissed_v1';
  const PUSH_ENDPOINT = '/.netlify/functions/push-subscription';
  const COPY = {
    install: {
      title: 'Daimi-ni ana ekrana əlavə edin',
      body: 'Safari-də Paylaş düyməsinə toxunun, sonra “Ana ekrana əlavə et” seçin. Daimi ayrıca tətbiq kimi açılacaq və bildirişləri qəbul edə biləcək.',
      primary: 'Bağla',
      close: 'Bağla'
    },
    push: {
      title: 'Daimi bildirişlərini aktiv edin',
      body: 'Yeni bonuslar, kampaniyalar və kart yenilikləri barədə vaxtında xəbər alın.',
      primary: 'Bildirişləri aktiv et',
      secondary: 'İndi yox',
      close: 'Bağla'
    },
    messages: {
      working: 'Bildirişlər aktivləşdirilir…',
      denied: 'Bildiriş icazəsi verilmədi. İcazəni brauzer ayarlarından dəyişə bilərsiniz.',
      iosInstall: 'Bildirişləri aktiv etmək üçün Ana ekrana qısa yol yaradın (Paylaş → Ana Ekrana Əlavə Et) və yenidən sınayın.',
      permissionNeedsGesture: 'Brauzer icazə sorğusunu avtomatik blokladı. “Bildirişləri aktiv et” düyməsinə toxunaraq yenidən sınayın.',
      unsupported: 'Bu brauzer push bildirişlərini dəstəkləmir. Saytı dəstəklənən brauzerdə və HTTPS bağlantısı ilə açın.',
      saved: 'Bildirişlər aktivdir.',
      missingKeys: 'Bildiriş xidməti qurulmayıb. Sayt administratoruna müraciət edin.',
      missingRestaurant: 'Bildiriş abunəliyi üçün restoran linki tələb olunur.',
      missingCustomer: 'Bildirişləri aktivləşdirmək üçün əvvəl hesabınıza daxil olun.',
      failed: 'Bildirişləri aktivləşdirmək alınmadı. Yenidən cəhd edin.'
    }
  };

  function translate(value) {
    return window.DaimiI18n?.t(value) || value;
  }

  function safeSet(key) {
    try { localStorage.setItem(key, '1'); } catch (error) {
      console.warn('PWA seçimi yadda saxlanmadı:', error);
    }
  }

  function getSlug() {
    const value = new URLSearchParams(window.location.search).get('slug') || '';
    return /^[a-z0-9-]{1,80}$/.test(value) ? value : '';
  }

  function isIosSafari() {
    const ua = navigator.userAgent || '';
    const appleMobile = /iPhone|iPad|iPod/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const safari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
    return appleMobile && safari;
  }

  function isStandalone() {
    return navigator.standalone === true || Boolean(window.matchMedia?.('(display-mode: standalone)').matches);
  }

  function createPrompt(kind) {
    document.getElementById('daimiPwaPrompt')?.remove();
    const copy = COPY[kind];
    const overlay = document.createElement('div');
    overlay.id = 'daimiPwaPrompt';
    overlay.className = `daimi-pwa-overlay${kind === 'install' ? ' is-sheet' : ''}`;
    overlay.innerHTML = `
      <section class="daimi-pwa-dialog" role="dialog" aria-modal="true" aria-labelledby="daimiPwaTitle" aria-describedby="daimiPwaDescription" tabindex="-1">
        <button class="daimi-pwa-close" type="button" data-dismiss aria-label="${copy.close}">×</button>
        <div class="daimi-pwa-icon" aria-hidden="true">${kind === 'install' ? '↥' : '♧'}</div>
        <h2 id="daimiPwaTitle"></h2>
        <p id="daimiPwaDescription"></p>
        <div class="daimi-pwa-actions">
          <button class="daimi-pwa-primary" type="button" data-primary></button>
          ${kind === 'push' ? '<button class="daimi-pwa-secondary" type="button" data-dismiss></button>' : ''}
        </div>
        <p class="daimi-pwa-status" role="status" aria-live="polite"></p>
      </section>`;

    overlay.querySelector('#daimiPwaTitle').textContent = translate(copy.title);
    overlay.querySelector('#daimiPwaDescription').textContent = translate(copy.body);
    overlay.querySelector('[data-primary]').textContent = translate(copy.primary);
    overlay.querySelectorAll('[data-dismiss]').forEach(button => {
      button.setAttribute('aria-label', translate(copy.close));
      if (button.classList.contains('daimi-pwa-secondary')) button.textContent = translate(copy.secondary);
      button.addEventListener('click', () => {
        if (kind === 'install') safeSet(INSTALL_DISMISSED_KEY);
        overlay.remove();
      });
    });

    if (kind === 'install') {
      overlay.querySelector('[data-primary]').addEventListener('click', () => {
        safeSet(INSTALL_DISMISSED_KEY);
        overlay.remove();
      });
    } else {
      overlay.querySelector('[data-primary]').addEventListener('click', () => enablePush(overlay));
    }

    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        if (kind === 'install') safeSet(INSTALL_DISMISSED_KEY);
        overlay.remove();
      }
    });
    document.body.append(overlay);
    overlay.querySelector('.daimi-pwa-dialog').focus({ preventScroll: true });
    return overlay;
  }

  function setStatus(overlay, message, state) {
    const status = overlay.querySelector('.daimi-pwa-status');
    status.textContent = translate(message);
    status.dataset.state = state || '';
  }

  function decodeApplicationServerKey(value) {
    const padding = '='.repeat((4 - value.length % 4) % 4);
    const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = window.atob(base64);
    return Uint8Array.from(raw, character => character.charCodeAt(0));
  }

  async function getPushConfig() {
    if (!window.daimiPushConfigPromise) {
      window.daimiPushConfigPromise = fetch('/.netlify/functions/push-config', {
        credentials: 'same-origin',
        cache: 'no-store'
      }).then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || COPY.messages.missingKeys);
        if (!data.publicKey) throw new Error(COPY.messages.missingKeys);
        return data;
      }).catch(error => {
        window.daimiPushConfigPromise = null;
        throw error;
      });
    }
    return window.daimiPushConfigPromise;
  }

  function getCustomerId() {
    try {
      const saved = JSON.parse(localStorage.getItem(`daimi_customer_${getSlug()}`) || 'null');
      return typeof saved?.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(saved.id) ? saved.id : '';
    } catch { return ''; }
  }

  async function saveSubscription(subscription, customerId = getCustomerId()) {
    const slug = getSlug();
    if (!slug) throw new Error(COPY.messages.missingRestaurant);
    if (!customerId) throw new Error(COPY.messages.missingCustomer);
    const response = await fetch(PUSH_ENDPOINT, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug, customer_id: customerId, subscription: subscription.toJSON() })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || COPY.messages.failed);
    return data;
  }

  async function enablePush(overlay) {
    const button = overlay.querySelector('[data-primary]');
    button.disabled = true;
    setStatus(overlay, COPY.messages.working, '');
    try {
      if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) {
        throw new Error(COPY.messages.failed);
      }

      // Keep this permission request directly in the click handler's activation.
      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission !== 'granted') {
        setStatus(overlay, COPY.messages.denied, 'error');
        button.disabled = false;
        return;
      }

      const [config, registration] = await Promise.all([
        getPushConfig(),
        navigator.serviceWorker.ready
      ]);
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: decodeApplicationServerKey(config.publicKey)
        });
      }
      await saveSubscription(subscription);
      setStatus(overlay, COPY.messages.saved, 'success');
      window.setTimeout(() => overlay.remove(), 900);
    } catch (error) {
      const text = error.message === COPY.messages.missingKeys
        ? COPY.messages.missingKeys
        : error.message === COPY.messages.missingRestaurant
          ? COPY.messages.missingRestaurant
          : error.message === COPY.messages.missingCustomer
            ? COPY.messages.missingCustomer
          : COPY.messages.failed;
      setStatus(overlay, text, 'error');
      button.disabled = false;
    }
  }

  async function requestPermissionAndSubscribe() {
    if (!getSlug() || !getCustomerId()) throw new Error(COPY.messages.missingCustomer);
    if (isIosSafari() && !isStandalone()) {
      throw new Error(COPY.messages.iosInstall);
    }
    if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator) || !window.isSecureContext) {
      throw new Error(COPY.messages.unsupported);
    }
    let permission;
    try {
      permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
    } catch (error) {
      if (error?.name === 'NotAllowedError') throw new Error(COPY.messages.permissionNeedsGesture);
      throw error;
    }
    if (permission !== 'granted') {
      throw new Error(permission === 'default' ? COPY.messages.permissionNeedsGesture : COPY.messages.denied);
    }

    const registration = await navigator.serviceWorker.ready;
    const config = await getPushConfig();
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeApplicationServerKey(config.publicKey)
      });
    }
    await saveSubscription(subscription);
    return true;
  }

  async function initialize() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;

    let registration;
    try {
      registration = await navigator.serviceWorker.register('./service-worker.js', { scope: './' });
      await navigator.serviceWorker.ready;
    } catch (error) {
      console.warn('Daimi service worker qeydiyyatı alınmadı:', error);
      return;
    }

    if (!getSlug()) return;

    if (isIosSafari() && !isStandalone()) {
      return;
    }

    if (!('Notification' in window) || !registration.pushManager) return;
    const customerId = getCustomerId();
    if (!customerId) return;
    if (Notification.permission !== 'granted') return;
    try {
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) await saveSubscription(subscription, customerId);
    } catch (error) {
      console.warn('Bildiriş abunəliyi müştəri ilə əlaqələndirilmədi:', error);
    }
  }

  window.DaimiPush = {
    open() {
      if (!getSlug() || !getCustomerId()) return false;
      if (isIosSafari() && !isStandalone()) createPrompt('install');
      return true;
    },
    promptOnStartup() {
      if (!getSlug() || !getCustomerId()) return false;
      if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator) || !window.isSecureContext) return false;
      if (Notification.permission === 'granted') {
        this.syncCustomer();
        return true;
      }
      if (Notification.permission !== 'default') return false;
      if (isIosSafari() && !isStandalone()) createPrompt('install');
      else createPrompt('push');
      return true;
    },
    requestPermissionAndSubscribe,
    canRequestPermission() {
      return !(isIosSafari() && !isStandalone());
    },
    getInstallGuidance() {
      return COPY.messages.iosInstall;
    },
    async syncCustomer() {
      if (!getSlug() || !getCustomerId() || !('serviceWorker' in navigator) || !('Notification' in window) || Notification.permission !== 'granted') return;
      try {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) await saveSubscription(subscription);
      } catch (error) {
        console.warn('Bildiriş abunəliyi müştəri ilə əlaqələndirilmədi:', error);
      }
    }
  };
  window.dispatchEvent(new Event('daimi-pwa-ready'));

  window.addEventListener('daimi-language-change', () => {
    const overlay = document.getElementById('daimiPwaPrompt');
    if (!overlay) return;
    const install = overlay.classList.contains('is-sheet');
    const copy = COPY[install ? 'install' : 'push'];
    overlay.querySelector('#daimiPwaTitle').textContent = translate(copy.title);
    overlay.querySelector('#daimiPwaDescription').textContent = translate(copy.body);
    overlay.querySelector('[data-primary]').textContent = translate(copy.primary);
    const secondary = overlay.querySelector('.daimi-pwa-secondary');
    if (secondary) secondary.textContent = translate(copy.secondary);
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initialize().catch(error => console.warn('PWA başlanmadı:', error)), { once: true });
  } else {
    initialize().catch(error => console.warn('PWA başlanmadı:', error));
  }
})();
