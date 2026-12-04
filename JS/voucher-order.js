/**
 * Objednávka dárkového poukazu (poukaz.html)
 *
 * Formulář si při zobrazení načte nabídku z databáze (funkce
 * voucher_public_config v supabase-vouchers.sql): motivy poukazů, nabízené
 * částky a služby z ceníku. Cenu počítá průběžně jen pro přehled. Závazně ji
 * při odeslání spočítá znovu databáze (voucher_order_create) - prohlížeči
 * se nevěří.
 *
 * Po odeslání se ukáže potvrzení s platebními údaji a QR kódem pro platbu
 * z bankovní aplikace (formát QR Platba / SPD). Knihovna na QR kód se stahuje
 * až v tu chvíli.
 *
 * Inicializace běží při prvním načtení i po každém přepnutí pohledu routerem.
 */

// Pevná verze uložená přímo na webu, ne z CDN - viz JS/vendor/README.md.
const VOUCHER_QR_LIBRARY = 'JS/vendor/qrcode-generator-2.0.4.js';
let voucherQrLibraryPromise = null;

const ensureVoucherQrLibrary = () => {
  if (typeof window.qrcode === 'function') {
    return Promise.resolve(window.qrcode);
  }
  if (voucherQrLibraryPromise) {
    return voucherQrLibraryPromise;
  }

  voucherQrLibraryPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = VOUCHER_QR_LIBRARY;
    script.addEventListener('load', () => {
      if (typeof window.qrcode === 'function') {
        resolve(window.qrcode);
      } else {
        reject(new Error('Knihovna QR kódu se nenačetla'));
      }
    }, { once: true });
    script.addEventListener('error', () => reject(new Error('Knihovnu QR kódu se nepodařilo stáhnout')), {
      once: true
    });
    document.head.appendChild(script);
  }).catch((error) => {
    // Při výpadku sítě smí proběhnout další pokus.
    voucherQrLibraryPromise = null;
    throw error;
  });

  return voucherQrLibraryPromise;
};

// Text QR Platby podle standardu České bankovní asociace (SPD 1.0).
// Zprávu a jméno příjemce bez diakritiky a velkými písmeny: tak je umí
// každá banka a QR kód vyjde menší.
const voucherPaymentText = (info, total) => {
  const clean = (value, maxLength) => String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(0, maxLength)
    .trim();

  const parts = [
    'SPD',
    '1.0',
    `ACC:${info.iban}`,
    `AM:${Number(total).toFixed(2)}`,
    'CC:CZK',
    `X-VS:${info.variable_symbol}`
  ];
  const message = clean(info.message, 60);
  if (message) {
    parts.push(`MSG:${message}`);
  }
  const recipient = clean(info.account_name, 35);
  if (recipient) {
    parts.push(`RN:${recipient}`);
  }
  return parts.join('*');
};

const buildVoucherQr = (qrcode, text) => {
  const qr = qrcode(0, 'M');
  // Alfanumerický režim QR kódu zvládne jen velká písmena, číslice a pár
  // znaků - pak je kód menší a čitelnější. Jinak obecný bajtový režim.
  qr.addData(text, /^[0-9A-Z $%*+\-./:]*$/.test(text) ? 'Alphanumeric' : 'Byte');
  qr.make();
  return qr;
};

const VOUCHER_QR_MARGIN = 4;

const voucherQrSvg = (qr, label) => {
  const count = qr.getModuleCount();
  const size = count + VOUCHER_QR_MARGIN * 2;
  let path = '';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) {
        path += `M${col + VOUCHER_QR_MARGIN} ${row + VOUCHER_QR_MARGIN}h1v1h-1z`;
      }
    }
  }

  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('shape-rendering', 'crispEdges');

  const background = document.createElementNS(ns, 'rect');
  background.setAttribute('width', String(size));
  background.setAttribute('height', String(size));
  background.setAttribute('fill', '#fff');

  const modules = document.createElementNS(ns, 'path');
  modules.setAttribute('d', path);
  modules.setAttribute('fill', '#000');

  svg.append(background, modules);
  return svg;
};

const voucherQrPng = (qr) => new Promise((resolve, reject) => {
  const count = qr.getModuleCount();
  const scale = 12;
  const size = (count + VOUCHER_QR_MARGIN * 2) * scale;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, size, size);
  context.fillStyle = '#000';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) {
        context.fillRect((col + VOUCHER_QR_MARGIN) * scale, (row + VOUCHER_QR_MARGIN) * scale, scale, scale);
      }
    }
  }
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG se nevytvořil'))), 'image/png');
});

const initVoucherOrder = (signal) => {
  const root = document.querySelector('[data-voucher-order]');
  if (!root) {
    return;
  }

  const PHONE_LABEL = '+420 727 836 338';
  const PHONE_HREF = 'tel:+420727836338';
  const GENERIC_ERROR = 'Objednávku se nepodařilo odeslat. Zkuste to prosím za chvíli, nebo mi zavolejte.';
  const MIN_SUBMIT_DELAY_MS = 3000;
  const DEDICATION_MAX = 200;
  const DEDICATION_MAX_LINES = 4;

  const notice = root.querySelector('[data-voucher-notice]');
  const form = root.querySelector('[data-voucher-form]');
  const done = root.querySelector('[data-voucher-done]');
  if (!notice || !form || !done) {
    return;
  }

  const previewImage = form.querySelector('[data-voucher-preview-image]');
  const previewCaption = form.querySelector('[data-voucher-preview-caption]');
  const miniTotal = form.querySelector('[data-voucher-mini-total]');
  const templateStep = form.querySelector('[data-voucher-template-step]');
  const templatesEl = form.querySelector('[data-voucher-templates]');
  const presetsEl = form.querySelector('[data-voucher-presets]');
  const amountInput = form.querySelector('[data-voucher-amount]');
  const amountHint = form.querySelector('[data-voucher-amount-hint]');
  const servicesStep = form.querySelector('[data-voucher-services-step]');
  const servicesEl = form.querySelector('[data-voucher-services]');
  const dedicationInput = form.elements.dedication;
  const dedicationCount = form.querySelector('[data-voucher-dedication-count]');
  const transferText = form.querySelector('[data-voucher-transfer-text]');
  const cashChoice = form.querySelector('[data-voucher-cash-choice]');
  const cashInput = cashChoice.querySelector('input');
  const summaryItems = form.querySelector('[data-voucher-summary-items]');
  const totalEl = form.querySelector('[data-voucher-total]');
  const validityNote = form.querySelector('[data-voucher-validity-note]');
  const submitButton = form.querySelector('[data-voucher-submit]');
  const statusEl = form.querySelector('[data-voucher-status]');

  const formatNumber = (value) => new Intl.NumberFormat('cs-CZ').format(value);
  const formatCzk = (value) => `${formatNumber(value)} Kč`;
  const plural = (count, one, few, many) => {
    if (count === 1) {
      return one;
    }
    return count >= 2 && count <= 4 ? few : many;
  };

  let config = null;
  let services = [];
  let formShownAt = Date.now();

  /* ---------------------------------------------------------------
     Hlášky nad formulářem
     --------------------------------------------------------------- */

  // Text s telefonem jako odkazem. Bez innerHTML, ať se do stránky nedostane
  // nic, co by šlo vykreslit.
  const showNotice = (before, after = '') => {
    const paragraph = document.createElement('p');
    paragraph.append(before);
    if (after !== null) {
      const link = document.createElement('a');
      link.href = PHONE_HREF;
      link.textContent = PHONE_LABEL;
      paragraph.append(link, after);
    }
    notice.replaceChildren(paragraph);
    notice.hidden = false;
  };

  const setStatus = (message, type = '') => {
    statusEl.textContent = message;
    statusEl.dataset.state = type;
  };

  /* ---------------------------------------------------------------
     Sestavení formuláře podle nabídky z databáze
     --------------------------------------------------------------- */

  const selectedTemplate = () => {
    const checked = form.querySelector('input[name="template"]:checked');
    const templates = config?.templates || [];
    return templates.find((template) => template.id === checked?.value) || templates[0] || null;
  };

  const showTemplate = () => {
    const template = selectedTemplate();
    if (!template) {
      return;
    }
    previewImage.hidden = false;
    previewImage.src = encodeURI(template.image_path);
    previewImage.alt = `Motiv poukazu ${template.name}`;
    if (previewCaption && (config.templates || []).length > 1) {
      previewCaption.textContent = `Motiv ${template.name}. Hotový poukaz s vaším textem připravím a pošlu já.`;
    }
  };

  // Skutečné rozměry obrázku (motivy nemusí být čtvercové)
  previewImage.addEventListener('load', () => {
    if (previewImage.naturalWidth && previewImage.naturalHeight) {
      previewImage.width = previewImage.naturalWidth;
      previewImage.height = previewImage.naturalHeight;
    }
  });

  const buildTemplates = () => {
    const templates = config.templates || [];
    templatesEl.replaceChildren();
    templates.forEach((template, index) => {
      const label = document.createElement('label');
      label.className = 'voucher-template';

      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'template';
      input.value = template.id;
      input.checked = index === 0;

      const image = document.createElement('img');
      image.src = encodeURI(template.image_path);
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';

      const name = document.createElement('span');
      name.className = 'voucher-template__name';
      name.textContent = template.name;

      label.append(input, image, name);
      templatesEl.appendChild(label);
    });
    // Jediný motiv se jen ukáže v náhledu, vybírat není z čeho.
    templateStep.hidden = templates.length < 2;
    showTemplate();
  };

  const presets = () => (config.presets || []).filter((value) => Number.isInteger(value) && value > 0);

  const buildPresets = () => {
    presetsEl.replaceChildren();
    presets().forEach((value) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'voucher-amount';
      button.dataset.value = String(value);
      button.setAttribute('aria-pressed', 'false');
      button.textContent = formatCzk(value);
      button.addEventListener('click', () => {
        // Druhé kliknutí na vybranou částku ji zase zruší.
        amountInput.value = Number(amountInput.value) === value ? '' : String(value);
        amountInput.removeAttribute('aria-invalid');
        update();
      });
      presetsEl.appendChild(button);
    });
    presetsEl.hidden = !presets().length;

    amountInput.max = String(config.max_amount);
    amountHint.textContent = `Vlastní částka od ${formatCzk(config.min_amount)} do ${formatCzk(config.max_amount)}.`;
  };

  const buildServices = () => {
    const categories = window.SERVICE_CATEGORIES || [];
    const order = categories.map((category) => category.slug);
    const labelOf = (slug) => categories.find((category) => category.slug === slug)?.label || slug;

    const groups = new Map();
    services.forEach((service) => {
      if (!groups.has(service.category)) {
        groups.set(service.category, []);
      }
      groups.get(service.category).push(service);
    });

    const rank = (slug) => (order.indexOf(slug) === -1 ? 999 : order.indexOf(slug));
    const keys = Array.from(groups.keys()).sort((left, right) => rank(left) - rank(right));

    servicesEl.replaceChildren();
    keys.forEach((key) => {
      const group = document.createElement('details');
      group.className = 'voucher-service-group';

      const summary = document.createElement('summary');
      const title = document.createElement('span');
      title.className = 'voucher-service-group__title';
      title.textContent = labelOf(key);
      const count = document.createElement('span');
      count.className = 'voucher-service-group__count';
      count.hidden = true;
      summary.append(title, count);

      const list = document.createElement('div');
      list.className = 'voucher-service-group__list';

      groups.get(key)
        .sort((left, right) => left.sort_order - right.sort_order || left.name.localeCompare(right.name, 'cs'))
        .forEach((service) => {
          const label = document.createElement('label');
          label.className = 'voucher-service';

          const input = document.createElement('input');
          input.type = 'checkbox';
          input.name = 'service';
          input.value = service.id;

          const name = document.createElement('span');
          name.className = 'voucher-service__name';
          name.textContent = service.name;

          const meta = document.createElement('span');
          meta.className = 'voucher-service__meta';
          meta.textContent = `${service.duration_minutes} min · ${formatCzk(service.price_czk)}`;

          label.append(input, name, meta);
          list.appendChild(label);
        });

      group.append(summary, list);
      servicesEl.appendChild(group);
    });

    servicesStep.hidden = !services.length;
  };

  // Čísla kroků podle toho, které jsou vidět (motiv a služby mohou chybět).
  const renumberSteps = () => {
    let number = 0;
    form.querySelectorAll('.voucher-step').forEach((step) => {
      if (step.hidden) {
        return;
      }
      number += 1;
      const badge = step.querySelector('.voucher-step__number');
      if (badge) {
        badge.textContent = String(number);
      }
    });
  };

  /* ---------------------------------------------------------------
     Stav formuláře a průběžný přehled
     --------------------------------------------------------------- */

  const readState = () => {
    const amountRaw = amountInput.value.trim();
    const amount = amountRaw === '' ? 0 : Number(amountRaw);
    const selected = Array.from(form.querySelectorAll('input[name="service"]:checked'))
      .map((input) => services.find((service) => service.id === input.value))
      .filter(Boolean);
    const servicesTotal = selected.reduce((sum, service) => sum + service.price_czk, 0);
    const validAmount = Number.isFinite(amount) && amount > 0 ? amount : 0;

    return {
      amountRaw,
      amount,
      services: selected,
      total: Math.round(validAmount + servicesTotal),
      delivery: form.elements.delivery.value,
      payment: form.elements.payment.value,
      dedication: dedicationInput.value
    };
  };

  const summaryRow = (label, value) => {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = label;
    item.appendChild(name);
    if (value) {
      const price = document.createElement('span');
      price.className = 'voucher-summary__price';
      price.textContent = value;
      item.appendChild(price);
    }
    return item;
  };

  const syncPayment = () => {
    const physical = form.elements.delivery.value === 'physical';
    cashInput.disabled = !physical;
    cashChoice.classList.toggle('is-disabled', !physical);
    if (!physical && cashInput.checked) {
      form.querySelector('input[name="payment"][value="transfer"]').checked = true;
    }
  };

  const update = () => {
    const state = readState();

    presetsEl.querySelectorAll('.voucher-amount').forEach((button) => {
      button.setAttribute('aria-pressed', Number(button.dataset.value) === state.amount ? 'true' : 'false');
    });

    // Počet vybraných služeb u každé kategorie
    servicesEl.querySelectorAll('.voucher-service-group').forEach((group) => {
      const checked = group.querySelectorAll('input:checked').length;
      const count = group.querySelector('.voucher-service-group__count');
      count.hidden = !checked;
      count.textContent = `${checked} ${plural(checked, 'vybraná', 'vybrané', 'vybraných')}`;
    });

    const length = state.dedication.length;
    const lines = state.dedication ? state.dedication.split(/\r\n|\r|\n/).length : 0;
    dedicationCount.textContent = `${length} / ${DEDICATION_MAX} znaků${lines > DEDICATION_MAX_LINES ? ` · nejvýš ${DEDICATION_MAX_LINES} řádky` : ''}`;
    dedicationCount.dataset.state = lines > DEDICATION_MAX_LINES || length > DEDICATION_MAX ? 'error' : '';

    syncPayment();

    summaryItems.replaceChildren();
    if (state.amount > 0 && Number.isFinite(state.amount)) {
      summaryItems.appendChild(summaryRow('Částka na poukazu', formatCzk(state.amount)));
    }
    state.services.forEach((service) => {
      summaryItems.appendChild(summaryRow(`${service.label} · ${service.duration_minutes} min`, formatCzk(service.price_czk)));
    });
    if (!summaryItems.children.length) {
      const empty = summaryRow('Zatím nic nevybráno. Zvolte částku nebo službu.');
      empty.className = 'voucher-summary__empty';
      summaryItems.appendChild(empty);
    } else {
      const template = selectedTemplate();
      const details = [
        template && (config.templates || []).length > 1 ? `motiv ${template.name}` : '',
        state.delivery === 'physical' ? 'tištěný, k vyzvednutí v salonu' : 'digitální, e-mailem',
        state.payment === 'cash' ? 'platba hotově při převzetí' : 'platba převodem'
      ].filter(Boolean).join(' · ');
      const info = summaryRow(details.charAt(0).toUpperCase() + details.slice(1));
      info.className = 'voucher-summary__details';
      summaryItems.appendChild(info);
    }

    totalEl.textContent = formatCzk(state.total);
    miniTotal.textContent = formatCzk(state.total);
  };

  /* ---------------------------------------------------------------
     Kontrola před odesláním
     --------------------------------------------------------------- */

  const validate = (state) => {
    const allowedPresets = presets();
    if (state.amountRaw !== '' && (!Number.isInteger(state.amount) || state.amount < 0)) {
      return { field: amountInput, message: 'Částku zadejte prosím v celých korunách.' };
    }
    if (state.amount > 0 && !allowedPresets.includes(state.amount)
        && (state.amount < config.min_amount || state.amount > config.max_amount)) {
      return {
        field: amountInput,
        message: `Vlastní částka může být od ${formatCzk(config.min_amount)} do ${formatCzk(config.max_amount)}.`
      };
    }
    if (state.amount === 0 && !state.services.length) {
      return { field: amountInput, message: 'Vyberte prosím částku nebo alespoň jednu službu.' };
    }

    const dedication = state.dedication.trim();
    if (dedication.length > DEDICATION_MAX) {
      return { field: dedicationInput, message: `Věnování může mít nejvýš ${DEDICATION_MAX} znaků.` };
    }
    if (dedication && dedication.split(/\r\n|\r|\n/).length > DEDICATION_MAX_LINES) {
      return { field: dedicationInput, message: 'Věnování se musí vejít na 4 řádky.' };
    }

    const name = form.elements.name.value.trim();
    if (name.length < 2) {
      return { field: form.elements.name, message: 'Vyplňte prosím své jméno.' };
    }
    const email = form.elements.email.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return { field: form.elements.email, message: 'Zadejte prosím platnou e-mailovou adresu.' };
    }
    const phone = form.elements.phone.value.replace(/[\s().-]/g, '');
    if (phone && !/^\+?[0-9]{9,15}$/.test(phone)) {
      return {
        field: form.elements.phone,
        message: 'Telefonní číslo nevypadá správně. Zkontrolujte ho prosím, nebo pole nechte prázdné.'
      };
    }
    return null;
  };

  /* ---------------------------------------------------------------
     Potvrzení po odeslání
     --------------------------------------------------------------- */

  const doneTitle = done.querySelector('[data-voucher-done-title]');
  const doneLead = done.querySelector('[data-voucher-done-lead]');
  const payBlock = done.querySelector('[data-voucher-pay]');
  const payList = done.querySelector('[data-voucher-pay-list]');
  const qrFigure = done.querySelector('[data-voucher-qr-figure]');
  const qrHolder = done.querySelector('[data-voucher-qr]');
  const qrDownload = done.querySelector('[data-voucher-qr-download]');
  const doneItems = done.querySelector('[data-voucher-done-items]');
  const doneTotal = done.querySelector('[data-voucher-done-total]');
  const doneDetails = done.querySelector('[data-voucher-done-details]');
  const doneSave = done.querySelector('.voucher-done__save');
  const againButton = done.querySelector('[data-voucher-again]');

  let currentQr = null;
  let currentOrderNumber = null;

  const renderQr = async (info, total) => {
    currentQr = null;
    qrHolder.replaceChildren();
    qrFigure.hidden = false;
    qrDownload.hidden = true;
    try {
      const qrcode = await ensureVoucherQrLibrary();
      if (signal.aborted) {
        return;
      }
      currentQr = buildVoucherQr(qrcode, voucherPaymentText(info, total));
      qrHolder.appendChild(voucherQrSvg(currentQr, `QR kód pro platbu ${formatCzk(total)}`));
      qrDownload.hidden = false;
    } catch (error) {
      // Bez QR kódu se dá zaplatit podle údajů vedle něj.
      console.warn('QR kód se nepodařilo vytvořit:', error);
      qrFigure.hidden = true;
    }
  };

  qrDownload.addEventListener('click', async () => {
    if (!currentQr) {
      return;
    }
    try {
      const blob = await voucherQrPng(currentQr);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `qr-platba-poukaz-${currentOrderNumber}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (error) {
      console.warn('QR kód se nepodařilo uložit:', error);
    }
  });

  const payRow = (label, value) => {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    payList.append(term, detail);
  };

  const showDone = (result, state) => {
    const email = form.elements.email.value.trim();
    const total = Number(result.total) || state.total;
    const info = result.payment === 'transfer' ? result.payment_info : null;
    const physical = result.delivery === 'physical';
    currentOrderNumber = result.order_number;

    doneTitle.textContent = `Děkuji za objednávku č. ${result.order_number}`;

    const afterPayment = physical
      ? 'poukaz připravím a dám vám vědět, kdy si ho můžete vyzvednout v salonu.'
      : `poukaz připravím a pošlu vám ho na e-mail ${email}.`;

    if (result.payment === 'cash') {
      doneLead.textContent = 'Poukaz připravím a dám vám vědět e-mailem nebo telefonem, kdy si ho můžete '
        + 'vyzvednout v salonu. Zaplatíte hotově při převzetí.';
    } else if (info) {
      doneLead.textContent = `Zaplaťte prosím ${formatCzk(total)} převodem podle údajů níže. Jakmile platba dorazí, ${afterPayment}`;
    } else {
      doneLead.textContent = `Platební údaje vám pošlu na e-mail ${email}. Po zaplacení ${afterPayment}`;
    }

    payList.replaceChildren();
    payBlock.hidden = !info;
    doneSave.hidden = !info;
    if (info) {
      payRow('Částka', formatCzk(total));
      payRow('Číslo účtu', info.account_number || info.iban);
      payRow('Variabilní symbol', info.variable_symbol);
      payRow('Zpráva pro příjemce', info.message);
      renderQr(info, total);
    }

    doneItems.replaceChildren();
    if (Number(result.amount) > 0) {
      doneItems.appendChild(summaryRow('Částka na poukazu', formatCzk(Number(result.amount))));
    }
    (result.items || []).forEach((item) => {
      doneItems.appendChild(summaryRow(`${item.label} · ${item.duration_minutes} min`, formatCzk(item.price_czk)));
    });
    doneTotal.textContent = formatCzk(total);

    const template = selectedTemplate();
    const dedication = state.dedication.trim();
    doneDetails.textContent = [
      template ? `Motiv: ${template.name}` : '',
      physical ? 'Tištěný poukaz k vyzvednutí v salonu' : 'Digitální poukaz e-mailem',
      dedication ? `Věnování: „${dedication.replace(/\s*\n\s*/g, ' / ')}“` : ''
    ].filter(Boolean).join(' · ');

    form.hidden = true;
    notice.hidden = true;
    done.hidden = false;
    done.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    doneTitle.focus({ preventScroll: true });
  };

  againButton.addEventListener('click', () => {
    // Kontaktní údaje zůstanou, další poukaz se tak objedná rychleji.
    amountInput.value = '';
    dedicationInput.value = '';
    form.elements.note.value = '';
    form.querySelectorAll('input[name="service"]').forEach((input) => {
      input.checked = false;
    });
    form.querySelectorAll('.voucher-service-group').forEach((group) => {
      group.open = false;
    });
    setStatus('');
    update();
    formShownAt = Date.now();
    done.hidden = true;
    form.hidden = false;
    root.scrollIntoView({ behavior: 'auto', block: 'start' });
    root.querySelector('h1')?.focus({ preventScroll: true });
  });

  /* ---------------------------------------------------------------
     Události formuláře
     --------------------------------------------------------------- */

  form.addEventListener('input', (event) => {
    if (event.target instanceof HTMLElement) {
      event.target.removeAttribute('aria-invalid');
    }
    update();
  });

  form.addEventListener('change', (event) => {
    if (event.target.name === 'template') {
      showTemplate();
    }
    update();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const state = readState();
    const problem = validate(state);
    if (problem) {
      setStatus(problem.message, 'error');
      problem.field.setAttribute('aria-invalid', 'true');
      problem.field.focus({ preventScroll: true });
      problem.field.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    // Skryté pole vyplní jen bot - objednávka se tiše zahodí. Skutečnou
    // ochranu proti zneužití řeší limity v databázi.
    if (form.elements.website.value) {
      setStatus('Objednávka se odesílá, chvíli strpení…');
      return;
    }

    const payload = {
      template_id: selectedTemplate()?.id || null,
      amount: state.amount,
      service_ids: state.services.map((service) => service.id),
      dedication: state.dedication,
      delivery: state.delivery,
      payment: state.payment,
      name: form.elements.name.value,
      email: form.elements.email.value,
      phone: form.elements.phone.value,
      note: form.elements.note.value
    };

    submitButton.disabled = true;
    setStatus('Odesílám objednávku…');

    let result = null;
    let errorMessage = '';
    try {
      // Bot odesílá hned po načtení stránky. Člověka, který byl jen hodně
      // rychlý, krátké počkání nijak neomezí.
      const tooFast = MIN_SUBMIT_DELAY_MS - (Date.now() - formShownAt);
      if (tooFast > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, tooFast));
      }
      await window.ensureSupabase();
      const { data, error } = await window
        .getPublicSupabaseClient()
        .rpc('voucher_order_create', { p_order: payload });
      if (error) {
        // P0001 = hláška napsaná pro návštěvníka, ostatní chyby jsou technické.
        errorMessage = error.code === 'P0001' && error.message ? error.message : GENERIC_ERROR;
      } else if (!data || !data.order_number) {
        errorMessage = GENERIC_ERROR;
      } else {
        result = data;
      }
    } catch (error) {
      console.warn('Objednávka poukazu selhala:', error);
      errorMessage = GENERIC_ERROR;
    }

    if (signal.aborted) {
      return;
    }

    submitButton.disabled = false;
    if (errorMessage) {
      setStatus(errorMessage, 'error');
      return;
    }

    setStatus('');
    showDone(result, state);
  });

  /* ---------------------------------------------------------------
     Načtení nabídky
     --------------------------------------------------------------- */

  const loadConfig = async () => {
    if (!window.SUPABASE_CONFIG || !window.ensureSupabase) {
      throw new Error('Chybí nastavení Supabase');
    }
    await window.ensureSupabase();
    const { data, error } = await window.getPublicSupabaseClient().rpc('voucher_public_config');
    if (error) {
      throw error;
    }
    return data;
  };

  loadConfig()
    .then((data) => {
      if (signal.aborted) {
        return;
      }
      if (!data || !data.enabled || !(data.templates || []).length) {
        showNotice(
          'Objednávky poukazů přes web teď nepřijímám. Poukaz můžete koupit osobně v salonu, nebo po telefonické domluvě na čísle ',
          '.'
        );
        return;
      }

      config = data;
      services = (data.services || []).filter((service) => service && service.id && service.price_czk > 0);

      buildTemplates();
      buildPresets();
      buildServices();
      renumberSteps();

      transferText.textContent = data.transfer_ready
        ? 'Po odeslání objednávky se ukáže QR kód pro platbu z bankovní aplikace.'
        : 'Platební údaje vám pošlu e-mailem po odeslání objednávky.';

      const months = Number(data.validity_months) || 12;
      validityNote.textContent = `Poukaz platí ${months} ${plural(months, 'měsíc', 'měsíce', 'měsíců')} od vystavení.`;

      update();
      notice.hidden = true;
      form.hidden = false;
      formShownAt = Date.now();
    })
    .catch((error) => {
      if (signal.aborted) {
        return;
      }
      console.warn('Nabídku poukazů se nepodařilo načíst:', error);
      showNotice('Nabídku poukazů se teď nepodařilo načíst. Zkuste prosím obnovit stránku, nebo mi zavolejte na číslo ', '.');
    });
};

(() => {
  const register =
    window.AuraView?.register ??
    ((init) =>
      document.addEventListener('DOMContentLoaded', () =>
        init(new AbortController().signal)
      ));

  register(initVoucherOrder);
})();
