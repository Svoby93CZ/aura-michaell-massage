/**
 * Odběr novinek e-mailem (newsletter) v patičce
 *
 * Formulář pošle e-mail databázové funkci newsletter_subscribe v Supabase,
 * která ho předá do Brevo. Brevo pak návštěvníkovi pošle e-mail s odkazem
 * k potvrzení odběru (double opt-in). Po kliknutí na odkaz Brevo přesměruje
 * zpátky na web s ?odber=potvrzen a tady se zobrazí poděkování.
 * Podrobnosti a nastavení: supabase-newsletter.sql.
 *
 * Inicializace běží při prvním načtení i po každém přepnutí pohledu routerem.
 * Knihovna Supabase se stahuje až při odeslání formuláře.
 */

// ===== Bublina s nabídkou odběru =====
// Malá nabídka vlevo dole (vpravo je tlačítko "nahoru"), která po chvíli na
// webu upozorní na formulář v patičce. Počká, dokud je vidět lišta s cookies
// nebo formulář sám. Po zavření se 30 dní neukáže, po přihlášení už nikdy -
// to si pamatuje localStorage tohoto prohlížeče (viz zásady ochrany údajů).
// Je mimo #spa-root, takže při přepnutí stránky routerem zůstává.
const newsletterBubble = (() => {
  const STORAGE_KEY = 'am_newsletter_bubble';
  const SHOW_AFTER_MS = 8000;
  const RETRY_MS = 3000;
  const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

  let element = null;
  let timer = null;
  let formVisible = false;
  // Pro prohlížeče bez localStorage (privátní režim) - aspoň do zavření stránky.
  let closedThisVisit = false;

  const readState = () => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    } catch {
      return null;
    }
  };

  const saveState = (state) => {
    closedThisVisit = true;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ state, ts: Date.now() }));
    } catch {
      // localStorage nedostupné - platí jen closedThisVisit
    }
  };

  const isSuppressed = () => {
    if (closedThisVisit) {
      return true;
    }
    const saved = readState();
    if (!saved) {
      return false;
    }
    // Záznam bez platného času (NaN) se bere jako čerstvé zavření.
    return saved.state === 'subscribed' || !(Date.now() - saved.ts >= SNOOZE_MS);
  };

  const hide = (state) => {
    window.clearTimeout(timer);
    timer = null;
    if (state) {
      saveState(state);
    }
    if (!element) {
      return;
    }
    const old = element;
    element = null;
    const hadFocus = old.contains(document.activeElement);
    old.classList.remove('is-visible');
    const remove = () => old.remove();
    old.addEventListener('transitionend', remove, { once: true });
    window.setTimeout(remove, 400);
    // Fokus by jinak zůstal na odebíraném prvku.
    if (hadFocus) {
      document.activeElement.blur();
    }
  };

  const build = () => {
    const bubble = document.createElement('aside');
    bubble.className = 'newsletter-bubble';
    bubble.setAttribute('aria-label', 'Novinky e-mailem');
    bubble.innerHTML = `
      <svg class="newsletter-bubble__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
        <rect x="3" y="5" width="18" height="14" rx="2.5"/>
        <path d="m4 7.5 8 6 8-6"/>
      </svg>
      <div class="newsletter-bubble__body">
        <p class="newsletter-bubble__title">Akce a novinky jako první</p>
        <p class="newsletter-bubble__text">Píšu jen občas a odhlásit se můžete jedním kliknutím.</p>
        <a class="newsletter-bubble__cta" href="#novinky">Odebírat novinky</a>
      </div>
      <button type="button" class="newsletter-bubble__close" aria-label="Zavřít nabídku odběru novinek">&times;</button>
    `;

    bubble.querySelector('.newsletter-bubble__close').addEventListener('click', () => hide('dismissed'));
    // Posun k formuláři obstará router (odkaz na kotvu #novinky).
    bubble.querySelector('.newsletter-bubble__cta').addEventListener('click', () => hide('dismissed'));
    bubble.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        hide('dismissed');
      }
    });
    return bubble;
  };

  const show = () => {
    timer = null;
    if (element || isSuppressed() || !document.getElementById('novinky')) {
      return;
    }
    // Lišta s cookies dole má přednost a formulář na obrazovce nabídku
    // nepotřebuje - zkusit to za chvíli znovu.
    if (document.querySelector('.cookie-consent') || formVisible) {
      timer = window.setTimeout(show, RETRY_MS);
      return;
    }
    element = build();
    document.body.appendChild(element);
    // Třída až v dalším snímku, aby proběhl přechod (vyjetí zespodu).
    requestAnimationFrame(() => requestAnimationFrame(() => element?.classList.add('is-visible')));
  };

  return {
    start() {
      if (!isSuppressed()) {
        timer = window.setTimeout(show, SHOW_AFTER_MS);
      }
    },
    // Formulář v patičce je vidět - bublina se zatím schová (nezavře).
    setFormVisible(visible) {
      formVisible = visible;
      element?.classList.toggle('is-away', visible);
    },
    markSubscribed() {
      hide('subscribed');
    }
  };
})();

// Poděkování po potvrzení odběru se ukáže nahoře pod menu, ne u formuláře:
// patička je až na konci dlouhé stránky a na telefonu by ji zakryla lišta
// s cookies, kterou člověk otevírající odkaz z e-mailu často ještě uvidí.
const showNewsletterConfirmation = (signal) => {
  const notice = document.createElement('div');
  notice.className = 'newsletter-notice';
  notice.setAttribute('role', 'status');

  const text = document.createElement('p');
  text.className = 'newsletter-notice__text';

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'newsletter-notice__close';
  close.setAttribute('aria-label', 'Zavřít oznámení');
  close.textContent = '×';

  notice.append(text, close);
  document.body.appendChild(notice);

  // Text až po vložení do stránky, aby ho čtečka obrazovky ohlásila.
  requestAnimationFrame(() => {
    const title = document.createElement('strong');
    title.textContent = 'Odběr je potvrzený.';
    text.append(title, ' Děkuji, že chcete dostávat novinky e-mailem.');
  });

  const remove = () => notice.remove();
  close.addEventListener('click', remove);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      remove();
    }
  }, { signal });
  // Při přechodu na jinou stránku oznámení zmizí.
  signal.addEventListener('abort', remove, { once: true });
};

const initNewsletter = (signal) => {
  const form = document.querySelector('[data-newsletter-form]');
  if (!form) {
    return;
  }

  const status = form.querySelector('[data-newsletter-status]');
  const submitButton = form.querySelector('button[type="submit"]');

  // Stejné pojistky proti jednoduchým botům jako v knize návštěv: skryté
  // pole, které vyplní jen bot, a minimální čas od zobrazení formuláře.
  // Obě tiše "uspějí" bez odeslání, aby bot nepoznal, že byl odhalen.
  // Skutečnou ochranu proti zneužití řeší limity v databázi.
  const formShownAt = Date.now();
  const MIN_SUBMIT_DELAY_MS = 1500;

  const GENERIC_ERROR = 'Přihlášení se nepodařilo. Zkuste to prosím později.';

  const setStatus = (message, type = '') => {
    status.textContent = message;
    status.dataset.state = type;
  };

  const successMessage = (email) =>
    `Skoro hotovo! Na adresu ${email} teď přijde e-mail s odkazem, kterým odběr potvrdíte. ` +
    'Když nedorazí do pár minut, podívejte se prosím do spamu.';

  // Návrat z potvrzovacího odkazu v e-mailu. Parametr se z adresy hned
  // odstraní, aby poděkování nevyskočilo znovu po obnovení stránky.
  const params = new URLSearchParams(location.search);
  if (params.get('odber') === 'potvrzen') {
    newsletterBubble.markSubscribed();
    showNewsletterConfirmation(signal);
    params.delete('odber');
    const query = params.toString();
    history.replaceState(
      history.state,
      '',
      `${location.pathname}${query ? `?${query}` : ''}${location.hash}`
    );
  }

  // Když je formulář na obrazovce, bublina s nabídkou se schová.
  const section = form.closest('.newsletter');
  if (section && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      ([entry]) => newsletterBubble.setFormVisible(entry.isIntersecting),
      { threshold: 0.2 }
    );
    observer.observe(section);
    signal.addEventListener('abort', () => {
      observer.disconnect();
      newsletterBubble.setFormVisible(false);
    }, { once: true });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) {
      return;
    }

    const formData = new FormData(form);
    const email = String(formData.get('email') || '').trim();

    const honeypotFilled = formData.get('website');
    const submittedTooFast = Date.now() - formShownAt < MIN_SUBMIT_DELAY_MS;
    if (honeypotFilled || submittedTooFast) {
      form.reset();
      setStatus(successMessage(email), 'success');
      return;
    }

    if (!window.SUPABASE_CONFIG || !window.ensureSupabase) {
      setStatus(GENERIC_ERROR, 'error');
      return;
    }

    submitButton.disabled = true;
    setStatus('Odesílám…');

    let errorMessage = '';
    try {
      await window.ensureSupabase();
      const { error } = await window
        .getPublicSupabaseClient()
        .rpc('newsletter_subscribe', { p_email: email });

      if (error) {
        // P0001 = hláška napsaná pro návštěvníka (neplatná adresa, limit
        // pokusů, odběr ještě není spuštěný). Ostatní chyby jsou technické.
        errorMessage = error.code === 'P0001' && error.message ? error.message : GENERIC_ERROR;
      }
    } catch (error) {
      console.warn('Přihlášení k odběru selhalo:', error);
      errorMessage = GENERIC_ERROR;
    }

    if (!errorMessage) {
      newsletterBubble.markSubscribed();
    }

    // Mezitím mohl návštěvník přejít na jinou stránku
    if (signal.aborted) {
      return;
    }

    submitButton.disabled = false;
    if (errorMessage) {
      setStatus(errorMessage, 'error');
      return;
    }

    form.reset();
    setStatus(successMessage(email), 'success');
  });
};

(() => {
  const register =
    window.AuraView?.register ??
    ((init) =>
      document.addEventListener('DOMContentLoaded', () =>
        init(new AbortController().signal)
      ));

  register(initNewsletter);
  // Bublina je jedna na celou návštěvu, ne na každý pohled.
  newsletterBubble.start();
})();
