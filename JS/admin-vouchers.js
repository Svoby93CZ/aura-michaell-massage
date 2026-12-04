/*
 * Administrace dárkových poukazů - záložka Poukazy v admin.html.
 *
 * Tři části:
 *   - Objednávky z poukaz.html. Správce je zkontroluje, schválí a stáhne
 *     hotový poukaz jako obrázek (JPG). Obrázek se kreslí přímo v prohlížeči
 *     na <canvas>: motiv + text v oblasti, kterou má motiv nastavenou.
 *   - Motivy: obrázky ze složky galerie/Poukazy/sablony/, oblast pro text,
 *     barva písma a jestli se motiv právě nabízí k objednání.
 *   - Nastavení: zapnutí objednávek, účet pro QR platbu, částky, platnost.
 *
 * Tabulky a pravidla přístupu jsou v supabase-vouchers.sql.
 */
(() => {
  const admin = window.AdminApp;
  if (!admin) {
    return;
  }

  const app = admin.app;
  const panel = app.querySelector('[data-admin-panel="poukazy"]');
  if (!panel) {
    return;
  }

  const templateImages = window.GALLERY_POUKAZY_SABLONY || [];

  const tabCountEl = app.querySelector('[data-vouchers-tab-count]');
  const statusEl = panel.querySelector('[data-vouchers-status]');
  const alertsEl = panel.querySelector('[data-voucher-alerts]');
  const viewButtons = Array.from(panel.querySelectorAll('[data-voucher-view]'));
  const viewPanels = Array.from(panel.querySelectorAll('[data-voucher-view-panel]'));

  const filterButtons = Array.from(panel.querySelectorAll('[data-voucher-filter]'));
  const searchInput = panel.querySelector('[data-voucher-search]');
  const refreshButton = panel.querySelector('[data-voucher-refresh]');
  const orderListEl = panel.querySelector('[data-voucher-order-list]');

  const templateListEl = panel.querySelector('[data-voucher-template-list]');
  const templateNewButton = panel.querySelector('[data-voucher-template-new]');

  const settingsForm = panel.querySelector('[data-voucher-settings-form]');
  const settingsStatus = panel.querySelector('[data-voucher-settings-status]');
  const settingsSubmit = panel.querySelector('[data-voucher-settings-submit]');
  const accountHint = panel.querySelector('[data-voucher-account-hint]');

  const orderModal = app.querySelector('[data-voucher-order-modal]');
  const orderForm = app.querySelector('[data-voucher-order-form]');
  const orderTitle = app.querySelector('#voucher-order-title');
  const orderBadge = app.querySelector('[data-voucher-order-badge]');
  const orderCanvas = app.querySelector('[data-voucher-order-canvas]');
  const orderCanvasEmpty = app.querySelector('[data-voucher-order-canvas-empty]');
  const orderDownload = app.querySelector('[data-voucher-order-download]');
  const orderDownloadHint = app.querySelector('[data-voucher-order-download-hint]');
  const orderFacts = app.querySelector('[data-voucher-order-facts]');
  const orderItems = app.querySelector('[data-voucher-order-items]');
  const orderTotal = app.querySelector('[data-voucher-order-total]');
  const orderNote = app.querySelector('[data-voucher-order-customer-note]');
  const orderNoteText = app.querySelector('[data-voucher-order-customer-note-text]');
  const orderValidHint = app.querySelector('[data-voucher-order-valid-hint]');
  const orderStatus = app.querySelector('[data-voucher-order-status]');
  const orderActions = app.querySelector('[data-voucher-order-actions]');
  const orderDelete = app.querySelector('[data-voucher-order-delete]');
  const orderMail = app.querySelector('[data-voucher-order-mail]');

  const templateModal = app.querySelector('[data-voucher-template-modal]');
  const templateForm = app.querySelector('[data-voucher-template-form]');
  const templateTitle = app.querySelector('#voucher-template-title');
  const templateStatus = app.querySelector('[data-voucher-template-status]');
  const templateSubmit = app.querySelector('[data-voucher-template-submit]');
  const templateImageHint = app.querySelector('[data-voucher-template-image-hint]');
  const templateCanvas = app.querySelector('[data-voucher-template-canvas]');
  const templateCanvasEmpty = app.querySelector('[data-voucher-template-canvas-empty]');
  const templateLongSample = app.querySelector('[data-voucher-template-long-sample]');
  const areaEditor = app.querySelector('[data-voucher-area-editor]');
  const areaEl = app.querySelector('[data-voucher-area]');
  const areaHandle = app.querySelector('[data-voucher-area-handle]');

  if (!orderListEl || !orderForm || !templateForm || !settingsForm) {
    return;
  }

  let client = null;
  let orders = [];
  let templates = [];
  let settings = null;
  let filter = 'new';
  let currentOrderId = null;
  let orderDirty = false;
  let editingTemplateId = null;
  let templateDirty = false;
  let lastFocused = null;
  let loadFailed = false;

  /* ---------------------------------------------------------------
     Drobné pomocníky
     --------------------------------------------------------------- */

  const setStatus = (target, message, type = '') => {
    if (!target) {
      return;
    }
    target.textContent = message;
    target.dataset.state = type;
  };

  const numberFormat = new Intl.NumberFormat('cs-CZ');
  // Nezlomitelná mezera, aby se "1 500 Kč" na poukazu nerozdělilo na dva řádky.
  const czk = (value) => `${numberFormat.format(value)}\u00a0Kč`;
  // Do e-mailu obyčejné mezery - některé poštovní programy nezlomitelné kazí.
  const czkPlain = (value) => czk(value).replace(/[\u00a0\u202f]/g, ' ');

  const dayFormat = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' });
  const dateTimeFormat = new Intl.DateTimeFormat('cs-CZ', {
    day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });

  const pad = (value) => String(value).padStart(2, '0');
  const toIsoDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const parseIsoDate = (value) => {
    const [year, month, day] = String(value).split('-').map(Number);
    return new Date(year, month - 1, day);
  };
  const formatDay = (isoDate) => dayFormat.format(parseIsoDate(isoDate));
  const formatTimestamp = (value) => dateTimeFormat.format(new Date(value));
  const formatTimestampDay = (value) => dayFormat.format(new Date(value));

  // Stejné počítání jako v databázi (date + interval): 31. 1. + 1 měsíc = 28. 2.
  const addMonths = (date, months) => {
    const result = new Date(date.getFullYear(), date.getMonth() + months, 1);
    const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
    result.setDate(Math.min(date.getDate(), lastDay));
    return result;
  };

  // Platnost, kterou poukaz dostane, když ho dnes schválíte.
  const provisionalValidity = () => toIsoDate(addMonths(new Date(), settings ? settings.validity_months : 12));

  const searchKey = (value) => String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const plural = (count, one, few, many) => {
    if (count === 1) {
      return one;
    }
    return count >= 2 && count <= 4 ? few : many;
  };

  const normalizeText = (value) => String(value || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();

  const templateById = (id) => templates.find((template) => template.id === id) || null;
  const currentOrder = () => orders.find((order) => order.id === currentOrderId) || null;

  const STATUS = {
    new: { label: 'Nová', badge: 'admin-badge--wait' },
    approved: { label: 'Schválená', badge: 'admin-badge--ok' },
    redeemed: { label: 'Uplatněná', badge: 'admin-badge--gold' },
    cancelled: { label: 'Zrušená', badge: 'admin-badge--muted' }
  };

  const statusBadge = (order) => {
    const badge = document.createElement('span');
    const info = STATUS[order.status] || STATUS.new;
    badge.className = `admin-badge ${info.badge}`;
    badge.textContent = info.label;
    return badge;
  };

  const paymentBadge = (order) => {
    const badge = document.createElement('span');
    if (order.paid_at) {
      badge.className = 'admin-badge admin-badge--ok';
      badge.textContent = 'Zaplaceno';
    } else if (order.payment === 'cash') {
      badge.className = 'admin-badge admin-badge--muted';
      badge.textContent = 'Hotově při převzetí';
    } else {
      badge.className = 'admin-badge admin-badge--wait';
      badge.textContent = 'Čeká na platbu';
    }
    return badge;
  };

  // Text hodnoty na poukazu, když ho správce nepřepsal.
  const defaultVoucherText = (order) => {
    const items = Array.isArray(order.items) ? order.items : [];
    const lines = [];
    if (order.amount_czk > 0) {
      lines.push(`V hodnotě ${czk(order.amount_czk)}`);
    }
    items.forEach((item) => {
      const duration = item.duration_minutes ? ` (${item.duration_minutes}\u00a0min)` : '';
      lines.push(`${order.amount_czk > 0 ? '+ ' : ''}${item.label || item.name}${duration}`);
    });
    return lines.join('\n');
  };

  const orderSummary = (order) => {
    const parts = [];
    if (order.amount_czk > 0) {
      parts.push(czk(order.amount_czk));
    }
    (Array.isArray(order.items) ? order.items : []).forEach((item) => parts.push(item.label || item.name));
    return parts.join(' + ');
  };

  const isMissingTable = (error) => Boolean(error) && (
    error.code === '42P01'
    || error.code === 'PGRST205'
    || /schema cache|does not exist/i.test(error.message || '')
  );

  /* ---------------------------------------------------------------
     Kreslení poukazu na <canvas>
     --------------------------------------------------------------- */

  // Znaky s českou diakritikou: podle nich prohlížeč stáhne i část písma
  // s latin-ext (písma jsou rozdělená podle unicode-range, viz style.css).
  const FONT_SAMPLE = 'AaŽžŠšČčŘřĎďŤťŇňĚěŮůÚúÁáÉéÍíÓóÝý–·0123456789';

  // Velikost písma každé části vůči hlavnímu textu, výška řádku
  // a mezera nad částí (také vůči velikosti hlavního textu).
  const TEXT_PARTS = {
    main: { family: '"Cormorant Garamond", serif', weight: 600, size: 1, lineHeight: 1.2, gap: 0 },
    dedication: { family: '"Lavishly Yours", cursive', weight: 400, size: 1.35, lineHeight: 1.12, gap: 0.45 },
    footer: { family: '"Raleway", sans-serif', weight: 600, size: 0.36, lineHeight: 1.5, gap: 0.7 }
  };

  const imageCache = new Map();

  const loadImage = (path) => {
    if (!imageCache.has(path)) {
      const promise = new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`Obrázek ${path} se nepodařilo načíst.`));
        image.src = encodeURI(path);
      });
      // Nepovedené načtení si nepamatujeme, ať jde zkusit znovu.
      promise.catch(() => imageCache.delete(path));
      imageCache.set(path, promise);
    }
    return imageCache.get(path);
  };

  const loadFonts = (content) => {
    if (!document.fonts || typeof document.fonts.load !== 'function') {
      return Promise.resolve();
    }
    const text = [content.main, content.dedication, ...(content.footer || []), FONT_SAMPLE].join(' ');
    return Promise.all(
      Object.values(TEXT_PARTS).map((part) => document.fonts.load(`${part.weight} 32px ${part.family}`, text))
    ).catch(() => {});
  };

  // Šířka textu i s tahy, které u ozdobného písma přesahují za běžnou šířku.
  const textWidth = (ctx, text) => {
    const metrics = ctx.measureText(text);
    const ink = (metrics.actualBoundingBoxLeft || 0) + (metrics.actualBoundingBoxRight || 0);
    return Math.max(metrics.width, ink);
  };

  // Zalomí odstavec do řádků. Vrátí null, když se nevejde ani jedno slovo
  // (jen pokud force není zapnuté).
  const wrapParagraph = (ctx, paragraph, maxWidth, force) => {
    const words = paragraph.split(' ').filter(Boolean);
    if (!words.length) {
      return [''];
    }
    const lines = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (!line || textWidth(ctx, candidate) <= maxWidth) {
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
      if (!force && textWidth(ctx, line) > maxWidth) {
        return null;
      }
    }
    lines.push(line);
    return lines;
  };

  // Najde největší písmo, se kterým se celý text vejde do oblasti.
  const layoutText = (ctx, content, width, height) => {
    const parts = [];
    if (content.main) {
      parts.push({ kind: 'main', paragraphs: content.main.split('\n') });
    }
    if (content.dedication) {
      parts.push({ kind: 'dedication', paragraphs: content.dedication.split('\n') });
    }
    if (content.footer && content.footer.length) {
      parts.push({ kind: 'footer', pieces: content.footer });
    }
    if (!parts.length || width <= 0 || height <= 0) {
      return null;
    }

    const attempt = (base, force) => {
      let total = 0;
      const blocks = [];
      for (const [index, part] of parts.entries()) {
        const spec = TEXT_PARTS[part.kind];
        // Číslo poukazu a platnost musí jít přečíst, i když je hlavní text dlouhý.
        const fontSize = part.kind === 'footer' ? Math.max(base * spec.size, height * 0.05) : base * spec.size;
        const font = `${spec.weight} ${fontSize}px ${spec.family}`;
        ctx.font = font;

        let lines = [];
        if (part.kind === 'footer') {
          // Kód a platnost na jeden řádek, a když se nevejdou, pod sebe.
          const joined = part.pieces.join('  ·  ');
          lines = textWidth(ctx, joined) <= width ? [joined] : part.pieces.slice();
          if (!force && lines.some((line) => textWidth(ctx, line) > width)) {
            return null;
          }
        } else {
          for (const paragraph of part.paragraphs) {
            const wrapped = wrapParagraph(ctx, paragraph.trim(), width, force);
            if (!wrapped) {
              return null;
            }
            lines.push(...wrapped);
          }
        }

        const gap = index > 0 ? base * spec.gap : 0;
        const lineHeight = fontSize * spec.lineHeight;
        total += gap + lines.length * lineHeight;
        blocks.push({ kind: part.kind, font, lines, gap, lineHeight });
      }
      if (!force && total > height) {
        return null;
      }
      return { blocks, total };
    };

    const minBase = Math.max(2, height * 0.035);
    // Strop velikosti, aby krátký text ("V hodnotě 500 Kč") nebyl obří.
    const maxBase = Math.max(minBase, Math.min(height * 0.24, width * 0.1));

    let best = attempt(minBase, false);
    if (!best) {
      const forced = attempt(minBase, true);
      return forced ? { ...forced, fits: false } : null;
    }

    let low = minBase;
    let high = maxBase;
    for (let step = 0; step < 18; step += 1) {
      const middle = (low + high) / 2;
      const result = attempt(middle, false);
      if (result) {
        best = result;
        low = middle;
      } else {
        high = middle;
      }
    }
    return { ...best, fits: true };
  };

  const drawLayout = (ctx, layout, area, color) => {
    ctx.save();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const centerX = area.x + area.w / 2;
    let y = area.y + Math.max(0, (area.h - layout.total) / 2);
    layout.blocks.forEach((block) => {
      y += block.gap;
      ctx.font = block.font;
      ctx.globalAlpha = block.kind === 'footer' ? 0.88 : 1;
      block.lines.forEach((line) => {
        ctx.fillText(line, centerX, y + block.lineHeight / 2);
        y += block.lineHeight;
      });
    });
    ctx.restore();
  };

  // Nakreslí poukaz široký width pixelů. Vrátí false, když se text
  // do oblasti nevešel ani nejmenším písmem.
  const drawVoucher = (canvas, image, template, content, width) => {
    const ratio = image.naturalHeight / image.naturalWidth;
    canvas.width = Math.round(width);
    canvas.height = Math.round(width * ratio);

    const ctx = canvas.getContext('2d');
    // Bílý podklad: průhledné PNG by v JPG jinak zčernalo.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    const area = {
      x: (canvas.width * Number(template.text_left)) / 100,
      y: (canvas.height * Number(template.text_top)) / 100,
      w: (canvas.width * Number(template.text_width)) / 100,
      h: (canvas.height * Number(template.text_height)) / 100
    };
    // Malý okraj uvnitř oblasti, aby se písmo nelepilo na její hranu.
    const inset = Math.min(area.w, area.h) * 0.04;
    const inner = { x: area.x + inset, y: area.y + inset, w: area.w - inset * 2, h: area.h - inset * 2 };

    const layout = layoutText(ctx, content, inner.w, inner.h);
    if (layout) {
      drawLayout(ctx, layout, inner, template.text_color || '#3b2a1e');
    }
    return layout ? layout.fits : true;
  };

  // Náhled do plátna v okně. Překresluje se nejvýš jednou za snímek
  // a starší rozpracované kreslení se zahodí.
  const createPreview = (canvas, emptyEl, onRendered) => {
    let token = 0;
    let frame = 0;
    let job = null;

    const run = async () => {
      frame = 0;
      const current = job;
      const ticket = ++token;
      if (!current || !current.template || !current.template.image_path) {
        canvas.hidden = true;
        emptyEl.hidden = false;
        emptyEl.textContent = (current && current.emptyText) || '';
        onRendered(null);
        return;
      }
      try {
        const [image] = await Promise.all([loadImage(current.template.image_path), loadFonts(current.content)]);
        if (ticket !== token) {
          return;
        }
        const box = canvas.parentElement.clientWidth || 480;
        const width = Math.min(image.naturalWidth, Math.max(320, Math.round(box * (window.devicePixelRatio || 1))));
        const fits = drawVoucher(canvas, image, current.template, current.content, width);
        canvas.hidden = false;
        emptyEl.hidden = true;
        onRendered({ fits });
      } catch (error) {
        if (ticket !== token) {
          return;
        }
        canvas.hidden = true;
        emptyEl.hidden = false;
        emptyEl.textContent = 'Obrázek motivu se nepodařilo načíst. Je soubor pořád ve složce galerie/Poukazy/sablony/?';
        onRendered(null);
      }
    };

    return {
      render(nextJob) {
        job = nextJob;
        if (!frame) {
          frame = requestAnimationFrame(run);
        }
      },
      cancel() {
        token += 1;
        job = null;
        if (frame) {
          cancelAnimationFrame(frame);
          frame = 0;
        }
      }
    };
  };

  /* ---------------------------------------------------------------
     Načtení dat
     --------------------------------------------------------------- */

  const loadAll = async () => {
    setStatus(statusEl, 'Načítám poukazy…');
    refreshButton.disabled = true;

    const [ordersResult, templatesResult, settingsResult] = await Promise.all([
      client.from('voucher_orders').select('*').order('created_at', { ascending: false }).limit(1000),
      client.from('voucher_templates').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
      client.from('voucher_settings').select('*').eq('id', true).maybeSingle()
    ]);

    refreshButton.disabled = false;

    const error = ordersResult.error || templatesResult.error || settingsResult.error;
    loadFailed = Boolean(error || !settingsResult.data);
    if (loadFailed) {
      setStatus(
        statusEl,
        isMissingTable(error) || (!error && !settingsResult.data)
          ? 'Poukazy ještě nejsou v databázi připravené. Spusťte v Supabase SQL Editoru soubor supabase-vouchers.sql.'
          : 'Poukazy se nepodařilo načíst. Ověřte oprávnění administrátora a zkuste to znovu.',
        'error'
      );
      return false;
    }

    orders = ordersResult.data || [];
    templates = templatesResult.data || [];
    settings = settingsResult.data;

    renderAll({ withSettings: true });
    setStatus(statusEl, '');
    return true;
  };

  const loadTemplates = async () => {
    const { data, error } = await client
      .from('voucher_templates')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });

    if (error) {
      setStatus(statusEl, 'Motivy se nepodařilo načíst. Zkuste stránku obnovit.', 'error');
      return;
    }
    templates = data || [];
    renderAll();
  };

  // Formulář nastavení se plní jen při načtení a po jeho uložení, ať změna
  // motivu nesmaže rozepsané nastavení.
  const renderAll = ({ withSettings = false } = {}) => {
    renderAlerts();
    renderOrders();
    renderTemplates();
    if (withSettings) {
      fillSettingsForm();
    }
  };

  /* ---------------------------------------------------------------
     Přepínání částí a upozornění
     --------------------------------------------------------------- */

  const showView = (name) => {
    // Hláška o uložení patří k části, kterou správce opouští. Chyba načtení
    // ale platí pro celou záložku, ta zůstane.
    if (!loadFailed) {
      setStatus(statusEl, '');
    }
    viewButtons.forEach((button) => {
      const active = button.dataset.voucherView === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    viewPanels.forEach((section) => {
      section.hidden = section.dataset.voucherViewPanel !== name;
    });
    try {
      localStorage.setItem('am_admin_voucher_view', name);
    } catch (error) {
      /* Volbu si prostě nezapamatujeme. */
    }
  };

  viewButtons.forEach((button) => {
    button.addEventListener('click', () => showView(button.dataset.voucherView));
  });

  try {
    const storedView = localStorage.getItem('am_admin_voucher_view');
    if (storedView && viewButtons.some((button) => button.dataset.voucherView === storedView)) {
      showView(storedView);
    }
  } catch (error) {
    /* Bez localStorage zůstane výchozí část. */
  }

  const renderAlerts = () => {
    alertsEl.replaceChildren();
    if (!settings) {
      alertsEl.hidden = true;
      return;
    }

    const alerts = [];
    const anyAvailable = templates.some((template) => template.available);

    if (!settings.orders_enabled) {
      alerts.push({
        type: 'info',
        text: 'Objednávky poukazů na webu jsou vypnuté. Zákazníci na stránce objednávky uvidí jen telefonní kontakt.',
        action: 'Zapnout v nastavení',
        view: 'settings'
      });
    } else if (!anyAvailable) {
      alerts.push({
        type: 'warn',
        text: 'Žádný motiv se teď nenabízí k objednání, takže stránka objednávky je zavřená.',
        action: 'Vybrat motivy',
        view: 'templates'
      });
    }

    if (!settings.iban) {
      alerts.push({
        type: 'warn',
        text: 'Chybí číslo účtu. Zákazníci, kteří platí převodem, neuvidí QR kód.',
        action: 'Doplnit účet',
        view: 'settings'
      });
    }

    if (!alerts.length) {
      alerts.push({ type: 'ok', text: 'Objednávky poukazů na webu běží.' });
    }

    alerts.forEach((item) => {
      const box = document.createElement('div');
      box.className = 'admin-voucher-alert';
      box.dataset.type = item.type;

      const text = document.createElement('p');
      text.textContent = item.text;
      box.appendChild(text);

      if (item.action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'admin-action admin-action--small admin-action--secondary';
        button.textContent = item.action;
        button.addEventListener('click', () => showView(item.view));
        box.appendChild(button);
      }
      alertsEl.appendChild(box);
    });
    alertsEl.hidden = false;
  };

  /* ---------------------------------------------------------------
     Objednávky: výpis
     --------------------------------------------------------------- */

  filterButtons.forEach((button) => {
    button.dataset.label = button.textContent.trim();
    button.addEventListener('click', () => {
      filter = button.dataset.voucherFilter;
      filterButtons.forEach((item) => {
        const active = item === button;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderOrders();
    });
  });

  searchInput.addEventListener('input', () => renderOrders());
  refreshButton.addEventListener('click', () => loadAll());

  const visibleOrders = () => {
    const query = searchKey(searchInput.value.trim());
    // Hledá se ve všech objednávkách bez ohledu na filtr - typicky podle
    // kódu poukazu, se kterým zákazník přijde do salonu.
    if (query) {
      return orders.filter((order) => searchKey([
        order.order_number,
        order.customer_name,
        order.customer_email,
        order.customer_phone,
        order.voucher_code,
        order.template_name
      ].join(' ')).includes(query));
    }
    return filter === 'all' ? orders : orders.filter((order) => order.status === filter);
  };

  const buildOrderRow = (order) => {
    const row = document.createElement('article');
    row.className = 'admin-voucher-order';
    row.dataset.status = order.status;

    const thumb = document.createElement('div');
    thumb.className = 'admin-voucher-order__thumb';
    const template = templateById(order.template_id);
    if (template) {
      const img = document.createElement('img');
      img.src = encodeURI(template.image_path);
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        thumb.textContent = '🎁';
      });
      thumb.appendChild(img);
    } else {
      thumb.textContent = '🎁';
    }

    const body = document.createElement('div');
    body.className = 'admin-voucher-order__body';

    const title = document.createElement('div');
    title.className = 'admin-voucher-order__title';
    const number = document.createElement('strong');
    number.textContent = `č. ${order.order_number}`;
    const name = document.createElement('span');
    name.className = 'admin-voucher-order__name';
    name.textContent = order.customer_name;
    title.append(number, name, statusBadge(order), paymentBadge(order));

    const content = document.createElement('p');
    content.className = 'admin-voucher-order__content';
    const hasItems = Array.isArray(order.items) && order.items.length > 0;
    content.textContent = hasItems
      ? `${czk(order.total_czk)} · ${orderSummary(order)}`
      : `${czk(order.total_czk)} · poukaz na částku`;

    const meta = document.createElement('p');
    meta.className = 'admin-voucher-order__meta';
    meta.textContent = [
      formatTimestamp(order.created_at),
      order.delivery === 'physical' ? 'tištěný' : 'digitální',
      order.payment === 'cash' ? 'hotově' : 'převodem',
      order.template_name ? `motiv ${order.template_name}` : '',
      order.status === 'new' ? '' : order.voucher_code
    ].filter(Boolean).join(' · ');

    body.append(title, content, meta);

    if (order.dedication) {
      const dedication = document.createElement('p');
      dedication.className = 'admin-voucher-order__dedication';
      const short = order.dedication.replace(/\s+/g, ' ');
      dedication.textContent = `„${short.length > 90 ? `${short.slice(0, 88)}…` : short}“`;
      body.appendChild(dedication);
    }

    const actions = document.createElement('div');
    actions.className = 'admin-voucher-order__actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'admin-action admin-action--small';
    open.textContent = 'Otevřít';
    open.setAttribute('aria-label', `Otevřít objednávku č. ${order.order_number}`);
    open.addEventListener('click', () => openOrder(order.id));
    actions.appendChild(open);

    row.append(thumb, body, actions);
    return row;
  };

  const renderOrders = () => {
    const counts = { new: 0, approved: 0, redeemed: 0, cancelled: 0, all: orders.length };
    orders.forEach((order) => {
      counts[order.status] = (counts[order.status] || 0) + 1;
    });

    filterButtons.forEach((button) => {
      const count = counts[button.dataset.voucherFilter] || 0;
      button.textContent = button.dataset.label;
      if (count) {
        const badge = document.createElement('span');
        badge.className = 'admin-segmented__count';
        badge.textContent = String(count);
        button.appendChild(badge);
      }
    });

    if (tabCountEl) {
      tabCountEl.textContent = counts.new
        ? `${counts.new} ${plural(counts.new, 'nová objednávka', 'nové objednávky', 'nových objednávek')}`
        : 'Objednávky a motivy';
      tabCountEl.dataset.highlight = counts.new ? 'true' : 'false';
    }

    const visible = visibleOrders();
    orderListEl.replaceChildren();

    if (searchInput.value.trim()) {
      const hint = document.createElement('p');
      hint.className = 'admin-field__hint admin-voucher-orders__hint';
      hint.textContent = `Hledám ve všech objednávkách bez ohledu na filtr. Nalezeno: ${visible.length}.`;
      orderListEl.appendChild(hint);
    }

    if (!visible.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      if (!orders.length) {
        empty.textContent = 'Zatím nepřišla žádná objednávka poukazu.';
      } else if (searchInput.value.trim()) {
        empty.textContent = 'Hledání neodpovídá žádná objednávka.';
      } else {
        empty.textContent = filter === 'new' ? 'Žádné nové objednávky. Vše je vyřízené.' : 'V tomto filtru nejsou žádné objednávky.';
      }
      orderListEl.appendChild(empty);
      return;
    }

    visible.forEach((order) => orderListEl.appendChild(buildOrderRow(order)));
  };

  /* ---------------------------------------------------------------
     Objednávky: detail, schválení a stažení obrázku
     --------------------------------------------------------------- */

  const orderPreview = createPreview(orderCanvas, orderCanvasEmpty, (result) => {
    if (result && !result.fits) {
      setStatus(orderStatus, 'Text se do oblasti motivu nevejde. Zkraťte ho, nebo u motivu zvětšete oblast pro text.', 'error');
    } else if (orderStatus.dataset.state === 'error' && /nevejde/.test(orderStatus.textContent)) {
      setStatus(orderStatus, '');
    }
  });

  const orderValues = () => ({
    template_id: orderForm.elements.template_id.value || null,
    voucher_text: normalizeText(orderForm.elements.voucher_text.value),
    dedication: normalizeText(orderForm.elements.dedication.value),
    valid_until: orderForm.elements.valid_until.value || null,
    paid: orderForm.elements.paid.checked,
    admin_note: orderForm.elements.admin_note.value.trim()
  });

  const orderContent = (order, values) => ({
    main: values.voucher_text || defaultVoucherText(order),
    dedication: values.dedication,
    footer: [
      `Číslo poukazu ${order.voucher_code}`,
      `Platí do ${formatDay(values.valid_until || provisionalValidity())}`
    ]
  });

  const renderOrderPreview = () => {
    const order = currentOrder();
    if (!order) {
      return;
    }
    const values = orderValues();
    const template = templateById(values.template_id);
    orderPreview.render({
      template,
      content: orderContent(order, values),
      emptyText: templates.length
        ? 'Vyberte motiv poukazu.'
        : 'Zatím tu není žádný motiv. Přidejte ho v části Motivy.'
    });
  };

  const collectOrderChanges = (order) => {
    const values = orderValues();
    const changes = {};

    if (values.template_id !== (order.template_id || null) && values.template_id) {
      changes.template_id = values.template_id;
      const template = templateById(values.template_id);
      if (template) {
        changes.template_name = template.name;
      }
    }

    // Nezměněný navržený text se neukládá - poukaz pak dál sleduje obsah objednávky.
    const text = values.voucher_text === normalizeText(defaultVoucherText(order)) ? '' : values.voucher_text;
    if (text !== order.voucher_text) {
      changes.voucher_text = text;
    }
    if (values.dedication !== order.dedication) {
      changes.dedication = values.dedication;
    }
    if (values.valid_until !== (order.valid_until || null)) {
      changes.valid_until = values.valid_until;
    }
    if (values.paid && !order.paid_at) {
      changes.paid_at = new Date().toISOString();
    } else if (!values.paid && order.paid_at) {
      changes.paid_at = null;
    }
    if (values.admin_note !== order.admin_note) {
      changes.admin_note = values.admin_note;
    }
    return changes;
  };

  const mailHref = (order) => {
    const subject = `Dárkový poukaz – objednávka č. ${order.order_number}`;
    const lines = ['Dobrý den,', ''];
    const validity = order.valid_until ? ` Platí do ${formatDay(order.valid_until)}.` : '';

    if (order.status === 'approved' || order.status === 'redeemed') {
      if (order.delivery === 'digital') {
        lines.push(`v příloze posílám dárkový poukaz s číslem ${order.voucher_code}.${validity}`);
      } else {
        lines.push(`dárkový poukaz s číslem ${order.voucher_code} je připravený k vyzvednutí v salonu na adrese Šmilovského 663/1, Bruntál.${validity}`);
        if (!order.paid_at && order.payment === 'cash') {
          lines.push(`Při převzetí se platí hotově ${czkPlain(order.total_czk)}.`);
        }
      }
    } else if (order.status === 'new' && order.payment === 'transfer' && !order.paid_at) {
      lines.push(`děkuji za objednávku dárkového poukazu č. ${order.order_number}.`);
      if (settings && settings.account_number) {
        lines.push(`Platbu ${czkPlain(order.total_czk)} prosím pošlete na účet ${settings.account_number}, variabilní symbol ${order.order_number}.`);
      }
      lines.push(order.delivery === 'digital'
        ? 'Jakmile platba dorazí, poukaz vám pošlu e-mailem.'
        : 'Jakmile platba dorazí, poukaz připravím k vyzvednutí v salonu.');
    } else {
      lines.push(`píšu vám ohledně objednávky dárkového poukazu č. ${order.order_number}.`);
    }

    lines.push('', 'S pozdravem', 'Aura Michaell Massage');
    const to = encodeURIComponent(order.customer_email).replace(/%40/g, '@');
    return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join('\r\n'))}`;
  };

  const addFact = (label, value) => {
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    if (value instanceof Node) {
      detail.appendChild(value);
    } else {
      detail.textContent = value;
    }
    orderFacts.append(term, detail);
  };

  const link = (href, text) => {
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.textContent = text;
    return anchor;
  };

  const actionButton = (label, variant, handler, type = 'button') => {
    const button = document.createElement('button');
    button.type = type;
    button.className = `admin-action admin-action--small${variant ? ` admin-action--${variant}` : ''}`;
    button.textContent = label;
    if (handler) {
      button.addEventListener('click', handler);
    }
    return button;
  };

  const setOrderBusy = (busy) => {
    orderForm.querySelectorAll('button').forEach((button) => {
      button.disabled = busy;
    });
    if (!busy) {
      updateDownloadState(currentOrder());
    }
  };

  const updateDownloadState = (order) => {
    if (!order) {
      return;
    }
    const template = templateById(orderForm.elements.template_id.value);
    const approved = order.status === 'approved' || order.status === 'redeemed';
    orderDownload.disabled = !approved || !template;
    if (!template) {
      orderDownloadHint.textContent = 'Nejdřív vyberte motiv poukazu.';
    } else if (!approved) {
      orderDownloadHint.textContent = 'Obrázek půjde stáhnout po schválení — při něm se doplní platnost poukazu.';
    } else {
      orderDownloadHint.textContent = 'Obrázek v plném rozlišení, vhodný do e-mailu i k tisku. Neuložené změny se před stažením uloží.';
    }
  };

  const renderOrderActions = (order) => {
    orderActions.replaceChildren();
    const save = actionButton('Uložit změny', 'secondary', null, 'submit');

    if (order.status === 'new') {
      orderActions.append(
        actionButton('Zrušit objednávku', 'danger', () => {
          if (window.confirm(`Opravdu zrušit objednávku č. ${order.order_number}? Půjde ji zase obnovit.`)) {
            saveOrder({ status: 'cancelled' }, 'Objednávka je zrušená.');
          }
        }),
        save,
        actionButton('Schválit poukaz', '', () => {
          const values = orderValues();
          if (order.payment === 'transfer' && !values.paid
            && !window.confirm('Platba převodem zatím není označená jako zaplacená. Přesto poukaz schválit?')) {
            return;
          }
          saveOrder({ status: 'approved' }, 'Poukaz je schválený. Teď ho můžete stáhnout jako obrázek.');
        })
      );
    } else if (order.status === 'approved') {
      orderActions.append(
        actionButton('Vrátit mezi nové', 'secondary', () => saveOrder({ status: 'new' }, 'Objednávka je zase mezi novými.')),
        save,
        actionButton('Označit jako uplatněný', '', () => saveOrder({ status: 'redeemed' }, 'Poukaz je označený jako uplatněný.'))
      );
    } else if (order.status === 'redeemed') {
      orderActions.append(
        actionButton('Vrátit mezi schválené', 'secondary', () => saveOrder({ status: 'approved' }, 'Poukaz je zase mezi schválenými.')),
        save
      );
    } else {
      orderActions.append(
        actionButton('Obnovit objednávku', 'secondary', () => saveOrder({ status: 'new' }, 'Objednávka je obnovená mezi novými.')),
        save
      );
    }
  };

  const fillOrderTemplateSelect = (order) => {
    const select = orderForm.elements.template_id;
    select.replaceChildren();

    if (!order.template_id || !templateById(order.template_id)) {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = order.template_name
        ? `— motiv „${order.template_name}“ už neexistuje, vyberte jiný —`
        : '— vyberte motiv —';
      select.appendChild(placeholder);
    }

    templates.forEach((template) => {
      const option = document.createElement('option');
      option.value = template.id;
      option.textContent = template.available ? template.name : `${template.name} (nenabízí se)`;
      select.appendChild(option);
    });

    select.value = order.template_id && templateById(order.template_id) ? order.template_id : '';
  };

  const fillOrderForm = (order) => {
    orderTitle.textContent = `Objednávka č. ${order.order_number}`;
    const info = STATUS[order.status] || STATUS.new;
    orderBadge.className = `admin-badge ${info.badge}`;
    orderBadge.textContent = info.label;

    orderFacts.replaceChildren();
    addFact('Objednáno', formatTimestamp(order.created_at));
    addFact('Zákazník', order.customer_name);
    addFact('E-mail', link(`mailto:${encodeURIComponent(order.customer_email).replace(/%40/g, '@')}`, order.customer_email));
    addFact('Telefon', order.customer_phone ? link(`tel:${order.customer_phone}`, order.customer_phone) : '—');
    addFact('Podoba', order.delivery === 'physical' ? 'Tištěný, vyzvednutí v salonu' : 'Digitální, poslat e-mailem');
    addFact('Platba', order.payment === 'cash'
      ? 'Hotově při převzetí'
      : `Převodem, variabilní symbol ${order.order_number}`);
    addFact('Zaplaceno', order.paid_at ? formatTimestampDay(order.paid_at) : 'Zatím ne');
    addFact('Kód poukazu', order.voucher_code);
    if (order.approved_at) {
      addFact('Schváleno', formatTimestampDay(order.approved_at));
    }
    if (order.redeemed_at) {
      addFact('Uplatněno', formatTimestampDay(order.redeemed_at));
    }

    orderItems.replaceChildren();
    const addItem = (label, price) => {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = label;
      const value = document.createElement('strong');
      value.textContent = czk(price);
      item.append(name, value);
      orderItems.appendChild(item);
    };
    if (order.amount_czk > 0) {
      addItem('Částka na poukaz', order.amount_czk);
    }
    (Array.isArray(order.items) ? order.items : []).forEach((item) => {
      addItem(`${item.label || item.name}${item.duration_minutes ? ` · ${item.duration_minutes} min` : ''}`, item.price_czk);
    });
    orderTotal.textContent = czk(order.total_czk);

    orderNote.hidden = !order.customer_note;
    orderNoteText.textContent = order.customer_note || '';

    fillOrderTemplateSelect(order);
    orderForm.elements.voucher_text.value = order.voucher_text || '';
    orderForm.elements.voucher_text.placeholder = defaultVoucherText(order);
    orderForm.elements.dedication.value = order.dedication || '';
    orderForm.elements.valid_until.value = order.valid_until || '';
    orderForm.elements.paid.checked = Boolean(order.paid_at);
    orderForm.elements.admin_note.value = order.admin_note || '';

    orderValidHint.textContent = order.valid_until
      ? 'Datum na poukazu. Můžete ho změnit.'
      : `Při schválení se doplní samo: ${formatDay(provisionalValidity())}.`;

    orderMail.href = mailHref(order);
    renderOrderActions(order);
    updateDownloadState(order);
    orderDirty = false;
  };

  const openOrder = (id) => {
    const order = orders.find((item) => item.id === id);
    if (!order) {
      return;
    }
    currentOrderId = id;
    lastFocused = document.activeElement;
    setStatus(orderStatus, '');
    fillOrderForm(order);
    orderModal.hidden = false;
    document.body.classList.add('admin-modal-open');
    orderModal.querySelector('.admin-modal__dialog').scrollTop = 0;
    // Bez posunu: na telefonu je náhled poukazu nad formulářem a má zůstat vidět.
    orderForm.elements.template_id.focus({ preventScroll: true });
    renderOrderPreview();
  };

  const closeOrder = (force = false) => {
    const order = currentOrder();
    if (!force && order && orderDirty && Object.keys(collectOrderChanges(order)).length
      && !window.confirm('Máte neuložené změny. Zavřít objednávku bez uložení?')) {
      return;
    }
    orderPreview.cancel();
    orderModal.hidden = true;
    currentOrderId = null;
    orderDirty = false;
    document.body.classList.remove('admin-modal-open');
    if (lastFocused && typeof lastFocused.focus === 'function' && document.contains(lastFocused)) {
      lastFocused.focus();
    }
  };

  // Uloží změny z formuláře, případně i se změnou stavu. Vrátí uloženou
  // objednávku, nebo null při chybě.
  const saveOrder = async (extra = {}, successMessage = 'Změny jsou uložené.') => {
    const order = currentOrder();
    if (!order) {
      return null;
    }
    const changes = { ...collectOrderChanges(order), ...extra };
    if (!Object.keys(changes).length) {
      setStatus(orderStatus, 'Nic se nezměnilo.');
      return order;
    }

    setOrderBusy(true);
    setStatus(orderStatus, 'Ukládám…');

    const { data, error } = await client
      .from('voucher_orders')
      .update(changes)
      .eq('id', order.id)
      .select('*')
      .single();

    setOrderBusy(false);

    if (error || !data) {
      setStatus(orderStatus, `Uložení se nezdařilo: ${error ? error.message : 'objednávka nenalezena'}`, 'error');
      return null;
    }

    orders = orders.map((item) => (item.id === data.id ? data : item));
    renderOrders();
    if (currentOrderId === data.id) {
      fillOrderForm(data);
      renderOrderPreview();
      if (successMessage) {
        setStatus(orderStatus, successMessage, 'success');
      }
    }
    return data;
  };

  const downloadVoucher = async () => {
    let order = currentOrder();
    if (!order) {
      return;
    }
    if (Object.keys(collectOrderChanges(order)).length) {
      order = await saveOrder({}, null);
      if (!order) {
        return;
      }
    }
    const template = templateById(order.template_id);
    if (!template || !(order.status === 'approved' || order.status === 'redeemed')) {
      updateDownloadState(order);
      return;
    }

    orderDownload.disabled = true;
    setStatus(orderStatus, 'Připravuji obrázek…');

    try {
      const values = {
        voucher_text: order.voucher_text,
        dedication: order.dedication,
        valid_until: order.valid_until
      };
      const content = orderContent(order, values);
      const [image] = await Promise.all([loadImage(template.image_path), loadFonts(content)]);

      // Aspoň 2000 px po delší straně, aby byl text ostrý i v tisku.
      const longest = Math.max(image.naturalWidth, image.naturalHeight);
      const target = Math.min(4000, Math.max(longest, 2000));
      const canvas = document.createElement('canvas');
      drawVoucher(canvas, image, template, content, (image.naturalWidth * target) / longest);

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.93));
      if (!blob) {
        throw new Error('toBlob');
      }

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `poukaz-${order.order_number}-${order.voucher_code}.jpg`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setStatus(orderStatus, `Obrázek ${anchor.download} je stažený.`, 'success');
    } catch (error) {
      setStatus(orderStatus, 'Obrázek se nepodařilo připravit. Zkuste to prosím znovu.', 'error');
    } finally {
      updateDownloadState(currentOrder());
    }
  };

  orderForm.addEventListener('submit', (event) => {
    event.preventDefault();
    saveOrder();
  });

  orderForm.addEventListener('input', () => {
    orderDirty = true;
    renderOrderPreview();
  });

  orderForm.addEventListener('change', (event) => {
    orderDirty = true;
    if (event.target === orderForm.elements.template_id) {
      updateDownloadState(currentOrder());
    }
    renderOrderPreview();
  });

  // Do prázdného pole se nabídne navržený text, ať ho jde jen upravit.
  orderForm.elements.voucher_text.addEventListener('focus', () => {
    const field = orderForm.elements.voucher_text;
    if (!field.value && field.placeholder) {
      field.value = field.placeholder;
    }
  });

  orderDownload.addEventListener('click', downloadVoucher);

  orderDelete.addEventListener('click', async () => {
    const order = currentOrder();
    if (!order || !window.confirm(`Opravdu smazat objednávku č. ${order.order_number}? Tohle už nepůjde vrátit.`)) {
      return;
    }
    setOrderBusy(true);
    const { error } = await client.from('voucher_orders').delete().eq('id', order.id);
    setOrderBusy(false);
    if (error) {
      setStatus(orderStatus, `Objednávku se nepodařilo smazat: ${error.message}`, 'error');
      return;
    }
    orders = orders.filter((item) => item.id !== order.id);
    closeOrder(true);
    renderOrders();
    setStatus(statusEl, `Objednávka č. ${order.order_number} je smazaná.`, 'success');
  });

  app.querySelectorAll('[data-voucher-order-close]').forEach((button) => {
    button.addEventListener('click', () => closeOrder());
  });

  /* ---------------------------------------------------------------
     Motivy: výpis
     --------------------------------------------------------------- */

  const buildTemplateCard = (template, index) => {
    const card = document.createElement('article');
    card.className = 'admin-voucher-template';
    card.dataset.available = template.available ? 'true' : 'false';

    const figure = document.createElement('div');
    figure.className = 'admin-voucher-template__image';
    const img = document.createElement('img');
    img.src = encodeURI(template.image_path);
    img.alt = '';
    img.loading = 'lazy';
    // Obrázek mohl ze složky zmizet - motiv pak nejde objednat ani nakreslit.
    img.addEventListener('error', () => {
      const missing = document.createElement('p');
      missing.className = 'admin-voucher-template__missing';
      missing.textContent = 'Obrázek motivu ve složce chybí. Nahrajte ho znovu, nebo vyberte jiný.';
      figure.replaceChildren(missing);
    });
    figure.appendChild(img);

    const body = document.createElement('div');
    body.className = 'admin-voucher-template__body';

    const title = document.createElement('div');
    title.className = 'admin-voucher-template__title';
    const name = document.createElement('strong');
    name.textContent = template.name;
    const badge = document.createElement('span');
    badge.className = template.available ? 'admin-badge admin-badge--ok' : 'admin-badge admin-badge--muted';
    badge.textContent = template.available ? 'Nabízí se' : 'Nenabízí se';
    title.append(name, badge);

    const used = orders.filter((order) => order.template_id === template.id).length;
    const meta = document.createElement('p');
    meta.className = 'admin-voucher-template__meta';
    meta.textContent = `${template.image_path.replace('galerie/Poukazy/sablony/', '')} · ${used
      ? `${used} ${plural(used, 'objednávka', 'objednávky', 'objednávek')}`
      : 'zatím bez objednávek'}`;

    body.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'admin-voucher-template__actions';

    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'admin-icon-button admin-icon-button--small';
    up.textContent = '↑';
    up.title = 'Posunout dopředu';
    up.setAttribute('aria-label', `Posunout motiv „${template.name}“ dopředu`);
    up.disabled = index === 0;
    up.addEventListener('click', () => moveTemplate(index, -1));

    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'admin-icon-button admin-icon-button--small';
    down.textContent = '↓';
    down.title = 'Posunout dozadu';
    down.setAttribute('aria-label', `Posunout motiv „${template.name}“ dozadu`);
    down.disabled = index === templates.length - 1;
    down.addEventListener('click', () => moveTemplate(index, 1));

    const edit = actionButton('Upravit', '', () => openTemplate(template));
    const toggle = actionButton(template.available ? 'Přestat nabízet' : 'Nabízet', 'secondary', () => (
      updateTemplate(template.id, { available: !template.available },
        template.available ? `Motiv „${template.name}“ se už nenabízí.` : `Motiv „${template.name}“ se teď nabízí k objednání.`)
    ));
    const remove = actionButton('Smazat', 'danger', () => deleteTemplate(template, used));

    actions.append(up, down, edit, toggle, remove);
    card.append(figure, body, actions);
    return card;
  };

  const renderTemplates = () => {
    templateListEl.replaceChildren();
    if (!templates.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = templateImages.length
        ? 'Zatím tu není žádný motiv. Přidejte první pomocí tlačítka výše.'
        : 'Zatím tu není žádný motiv. Nejdřív nahrajte obrázky motivů do složky galerie/Poukazy/sablony/ a pak je tu přidejte.';
      templateListEl.appendChild(empty);
      return;
    }
    templates.forEach((template, index) => templateListEl.appendChild(buildTemplateCard(template, index)));
  };

  const updateTemplate = async (id, changes, message) => {
    const { error } = await client.from('voucher_templates').update(changes).eq('id', id);
    if (error) {
      setStatus(statusEl, `Změnu se nepodařilo uložit: ${error.message}`, 'error');
      return;
    }
    await loadTemplates();
    setStatus(statusEl, message, 'success');
  };

  const deleteTemplate = async (template, used) => {
    const question = used
      ? `Motiv „${template.name}“ je použitý v ${used} ${plural(used, 'objednávce', 'objednávkách', 'objednávkách')}. `
        + 'Po smazání u nich bude potřeba vybrat jiný motiv. Pokud ho jen nechcete nabízet, stačí ho vypnout. Opravdu smazat?'
      : `Opravdu smazat motiv „${template.name}“? Obrázek ve složce zůstane.`;
    if (!window.confirm(question)) {
      return;
    }
    const { error } = await client.from('voucher_templates').delete().eq('id', template.id);
    if (error) {
      setStatus(statusEl, `Motiv se nepodařilo smazat: ${error.message}`, 'error');
      return;
    }
    // Objednávky s tímto motivem ho v databázi ztratily (on delete set null).
    orders = orders.map((order) => (order.template_id === template.id ? { ...order, template_id: null } : order));
    await loadTemplates();
    setStatus(statusEl, `Motiv „${template.name}“ je smazaný.`, 'success');
  };

  // Prohození dvou sousedních motivů. Pořadí se přečísluje na 10, 20, 30…
  const moveTemplate = async (index, direction) => {
    const target = index + direction;
    if (target < 0 || target >= templates.length) {
      return;
    }
    const reordered = templates.slice();
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    setStatus(statusEl, 'Ukládám pořadí…');
    const results = await Promise.all(reordered.map((template, position) => (
      client.from('voucher_templates').update({ sort_order: (position + 1) * 10 }).eq('id', template.id)
    )));
    await loadTemplates();
    if (results.some((result) => result.error)) {
      setStatus(statusEl, 'Pořadí se nepodařilo uložit celé. Zkuste to prosím znovu.', 'error');
    } else {
      setStatus(statusEl, 'Pořadí motivů je uložené. V tomhle pořadí je uvidí i zákazníci.', 'success');
    }
  };

  /* ---------------------------------------------------------------
     Motivy: editor s oblastí pro text
     --------------------------------------------------------------- */

  const DEFAULT_AREA = { left: 12, top: 52, width: 76, height: 34 };
  let area = { ...DEFAULT_AREA };
  let templateImageReady = false;

  const templatePreview = createPreview(templateCanvas, templateCanvasEmpty, (result) => {
    templateImageReady = Boolean(result);
    areaEl.hidden = !templateImageReady;
  });

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const roundHalf = (value) => Math.round(value * 2) / 2;

  const normalizeArea = (next) => {
    const width = clamp(next.width, 5, 100);
    const height = clamp(next.height, 5, 100);
    return {
      left: clamp(next.left, 0, 100 - width),
      top: clamp(next.top, 0, 100 - height),
      width,
      height
    };
  };

  const sampleContent = () => {
    const validity = `Platí do ${formatDay(provisionalValidity())}`;
    if (templateLongSample.checked) {
      return {
        main: `V hodnotě ${czk(1000)}\n+ Klasická masáž – záda a šíje (50\u00a0min)\n+ Sportovní masáž – šíje (15\u00a0min)`,
        dedication: 'Milá Jano, ať se ti krásně odpočívá.\nS láskou Petr',
        footer: ['Číslo poukazu AM-K7P2-9XQD', validity]
      };
    }
    return {
      main: `V hodnotě ${czk(1500)}`,
      dedication: 'Pro Janu s láskou',
      footer: ['Číslo poukazu AM-K7P2-9XQD', validity]
    };
  };

  const templateDraft = () => ({
    image_path: templateForm.elements.image_path.value,
    text_left: area.left,
    text_top: area.top,
    text_width: area.width,
    text_height: area.height,
    text_color: templateForm.elements.text_color.value || '#3b2a1e'
  });

  const renderTemplatePreview = () => {
    const draft = templateDraft();
    templatePreview.render({
      template: draft.image_path ? draft : null,
      content: sampleContent(),
      emptyText: templateImages.length
        ? 'Vyberte obrázek motivu.'
        : 'Ve složce galerie/Poukazy/sablony/ zatím není žádný obrázek.'
    });
  };

  const showArea = () => {
    areaEl.style.left = `${area.left}%`;
    areaEl.style.top = `${area.top}%`;
    areaEl.style.width = `${area.width}%`;
    areaEl.style.height = `${area.height}%`;
  };

  const writeAreaInputs = () => {
    templateForm.elements.text_left.value = String(roundHalf(area.left));
    templateForm.elements.text_top.value = String(roundHalf(area.top));
    templateForm.elements.text_width.value = String(roundHalf(area.width));
    templateForm.elements.text_height.value = String(roundHalf(area.height));
  };

  const setArea = (next, { inputs = true } = {}) => {
    area = normalizeArea(next);
    showArea();
    if (inputs) {
      writeAreaInputs();
    }
    renderTemplatePreview();
  };

  ['text_left', 'text_top', 'text_width', 'text_height'].forEach((name) => {
    templateForm.elements[name].addEventListener('change', () => {
      const read = (field, fallback) => {
        const value = Number(templateForm.elements[field].value);
        return Number.isFinite(value) ? value : fallback;
      };
      setArea({
        left: read('text_left', area.left),
        top: read('text_top', area.top),
        width: read('text_width', area.width),
        height: read('text_height', area.height)
      });
      templateDirty = true;
    });
  });

  // Tažení myší nebo prstem: uvnitř oblasti posun, za roh změna velikosti,
  // jinde se kreslí nová oblast.
  let drag = null;

  const pointerPercent = (event) => {
    const rect = templateCanvas.getBoundingClientRect();
    return {
      x: clamp(((event.clientX - rect.left) / rect.width) * 100, 0, 100),
      y: clamp(((event.clientY - rect.top) / rect.height) * 100, 0, 100)
    };
  };

  areaEditor.addEventListener('pointerdown', (event) => {
    if (!templateImageReady || event.button > 0) {
      return;
    }
    const point = pointerPercent(event);
    let mode = 'draw';
    if (event.target === areaHandle) {
      mode = 'resize';
    } else if (event.target === areaEl) {
      mode = 'move';
    }
    drag = { mode, start: point, area: { ...area } };
    areaEditor.setPointerCapture(event.pointerId);
    areaEditor.classList.add('is-dragging');
    event.preventDefault();
  });

  areaEditor.addEventListener('pointermove', (event) => {
    if (!drag) {
      return;
    }
    const point = pointerPercent(event);
    const dx = point.x - drag.start.x;
    const dy = point.y - drag.start.y;

    if (drag.mode === 'move') {
      setArea({ ...drag.area, left: drag.area.left + dx, top: drag.area.top + dy });
    } else if (drag.mode === 'resize') {
      setArea({
        ...drag.area,
        width: clamp(drag.area.width + dx, 5, 100 - drag.area.left),
        height: clamp(drag.area.height + dy, 5, 100 - drag.area.top)
      });
    } else if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      setArea({
        left: Math.min(drag.start.x, point.x),
        top: Math.min(drag.start.y, point.y),
        width: Math.max(5, Math.abs(dx)),
        height: Math.max(5, Math.abs(dy))
      });
    }
  });

  const endDrag = () => {
    if (!drag) {
      return;
    }
    const before = drag.area;
    drag = null;
    areaEditor.classList.remove('is-dragging');
    // Uložené hodnoty mají jen půlprocenta, ať je náhled stejný jako výsledek.
    setArea({
      left: roundHalf(area.left),
      top: roundHalf(area.top),
      width: roundHalf(area.width),
      height: roundHalf(area.height)
    });
    if (['left', 'top', 'width', 'height'].some((key) => area[key] !== before[key])) {
      templateDirty = true;
    }
  };

  areaEditor.addEventListener('pointerup', endDrag);
  areaEditor.addEventListener('pointercancel', endDrag);

  templateForm.elements.image_path.addEventListener('change', () => {
    templateDirty = true;
    renderTemplatePreview();
  });
  templateForm.elements.text_color.addEventListener('input', () => {
    templateDirty = true;
    renderTemplatePreview();
  });
  templateForm.elements.name.addEventListener('input', () => {
    templateDirty = true;
  });
  templateForm.elements.available.addEventListener('change', () => {
    templateDirty = true;
  });
  templateLongSample.addEventListener('change', renderTemplatePreview);

  const fillTemplateImageSelect = (current) => {
    const select = templateForm.elements.image_path;
    select.replaceChildren();

    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = templateImages.length ? '— vyberte obrázek —' : '— složka zatím nemá obrázky —';
    select.appendChild(empty);

    const paths = templateImages.slice();
    // Obrázek upravovaného motivu může být mimo složku se šablonami
    // (nebo už ze složky zmizel) - v nabídce ho ale musí být vidět.
    if (current && !paths.includes(current)) {
      paths.unshift(current);
    }
    paths.forEach((path) => {
      const option = document.createElement('option');
      option.value = path;
      option.textContent = path.replace('galerie/Poukazy/sablony/', '');
      select.appendChild(option);
    });
    select.value = current || '';

    templateImageHint.textContent = templateImages.length
      ? 'Obrázky se berou ze složky galerie/Poukazy/sablony/. Nový tam stačí nahrát přes GitHub — do nabídky se doplní zhruba do minuty.'
      : 'Složka galerie/Poukazy/sablony/ je zatím prázdná. Nahrajte do ní obrázky motivů přes GitHub a zhruba za minutu stránku obnovte.';
  };

  const openTemplate = (template) => {
    editingTemplateId = template ? template.id : null;
    lastFocused = document.activeElement;
    templateTitle.textContent = template ? `Úprava motivu: ${template.name}` : 'Nový motiv';
    setStatus(templateStatus, '');
    templateForm.reset();

    fillTemplateImageSelect(template ? template.image_path : '');
    templateForm.elements.name.value = template ? template.name : '';
    templateForm.elements.text_color.value = template ? template.text_color : '#3b2a1e';
    templateForm.elements.available.checked = template ? Boolean(template.available) : true;
    templateLongSample.checked = false;

    templateModal.hidden = false;
    document.body.classList.add('admin-modal-open');
    templateModal.querySelector('.admin-modal__dialog').scrollTop = 0;
    templateImageReady = false;
    areaEl.hidden = true;

    setArea(template ? {
      left: Number(template.text_left),
      top: Number(template.text_top),
      width: Number(template.text_width),
      height: Number(template.text_height)
    } : { ...DEFAULT_AREA });
    templateDirty = false;
    templateForm.elements.name.focus({ preventScroll: true });
  };

  const closeTemplate = (force = false) => {
    if (!force && templateDirty && !window.confirm('Máte neuložené změny motivu. Zavřít bez uložení?')) {
      return;
    }
    templatePreview.cancel();
    drag = null;
    templateModal.hidden = true;
    editingTemplateId = null;
    templateDirty = false;
    document.body.classList.remove('admin-modal-open');
    if (lastFocused && typeof lastFocused.focus === 'function' && document.contains(lastFocused)) {
      lastFocused.focus();
    }
  };

  app.querySelectorAll('[data-voucher-template-close]').forEach((button) => {
    button.addEventListener('click', () => closeTemplate());
  });

  templateNewButton.addEventListener('click', () => openTemplate(null));

  templateForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    const name = templateForm.elements.name.value.trim().replace(/\s+/g, ' ');
    const draft = templateDraft();
    const color = /^#[0-9a-f]{6}$/i.test(draft.text_color) ? draft.text_color.toLowerCase() : '#3b2a1e';

    if (name.length < 2) {
      setStatus(templateStatus, 'Zadejte prosím název motivu (aspoň 2 znaky).', 'error');
      templateForm.elements.name.focus();
      return;
    }
    if (!draft.image_path) {
      setStatus(templateStatus, 'Vyberte prosím obrázek motivu.', 'error');
      templateForm.elements.image_path.focus();
      return;
    }

    const payload = {
      name,
      image_path: draft.image_path,
      text_left: roundHalf(area.left),
      text_top: roundHalf(area.top),
      text_width: roundHalf(area.width),
      text_height: roundHalf(area.height),
      text_color: color,
      available: templateForm.elements.available.checked
    };

    const isEdit = Boolean(editingTemplateId);
    if (!isEdit) {
      payload.sort_order = templates.reduce((max, template) => Math.max(max, template.sort_order), 0) + 10;
    }

    templateSubmit.disabled = true;
    setStatus(templateStatus, 'Ukládám…');

    const { error } = isEdit
      ? await client.from('voucher_templates').update(payload).eq('id', editingTemplateId)
      : await client.from('voucher_templates').insert(payload);

    templateSubmit.disabled = false;

    if (error) {
      setStatus(templateStatus, `Uložení se nezdařilo: ${error.message}`, 'error');
      return;
    }

    closeTemplate(true);
    await loadTemplates();
    setStatus(statusEl, isEdit ? `Motiv „${name}“ je uložený.` : `Motiv „${name}“ je přidaný.`, 'success');
  });

  /* ---------------------------------------------------------------
     Nastavení: účet, částky, platnost
     --------------------------------------------------------------- */

  const mod97 = (digits) => {
    let remainder = 0;
    for (const digit of digits) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
    return remainder;
  };

  const ibanValid = (iban) => {
    if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) {
      return false;
    }
    const rearranged = `${iban.slice(4)}${iban.slice(0, 4)}`;
    const digits = rearranged.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
    return mod97(digits) === 1;
  };

  // Kontrolní součet českého čísla účtu (vyhláška ČNB): vážený součet
  // číslic musí být dělitelný 11.
  const czechChecksumValid = (digits, weights) => {
    const sum = digits.split('').reduce((total, digit, index) => total + Number(digit) * weights[index], 0);
    return sum % 11 === 0;
  };

  const formatIban = (iban) => iban.replace(/(.{4})/g, '$1 ').trim();

  // Z čísla účtu (19-2000145399/0800) nebo IBANu spočítá obojí.
  const parseAccount = (raw) => {
    const value = String(raw || '').trim();
    if (!value) {
      return { empty: true, iban: '', account: '' };
    }
    const compact = value.replace(/\s+/g, '').toUpperCase();

    if (/^[A-Z]{2}/.test(compact)) {
      if (!ibanValid(compact)) {
        return { error: 'IBAN nemá správný tvar nebo kontrolní číslice. Zkontrolujte ho prosím.' };
      }
      if (compact.startsWith('CZ') && compact.length === 24) {
        const bank = compact.slice(4, 8);
        const prefix = compact.slice(8, 14).replace(/^0+/, '');
        const number = compact.slice(14).replace(/^0+/, '');
        return { iban: compact, account: `${prefix ? `${prefix}-` : ''}${number}/${bank}` };
      }
      return { iban: compact, account: formatIban(compact) };
    }

    const match = compact.match(/^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/);
    if (!match) {
      return { error: 'Číslo účtu zadejte ve tvaru 123456789/0800 nebo 19-123456789/0800, případně jako IBAN.' };
    }
    const prefix = (match[1] || '').padStart(6, '0');
    const number = match[2].padStart(10, '0');
    const bank = match[3];

    if (/^0+$/.test(number)
      || !czechChecksumValid(prefix, [10, 5, 8, 4, 2, 1])
      || !czechChecksumValid(number, [6, 3, 7, 9, 10, 5, 8, 4, 2, 1])) {
      return { error: 'Tohle číslo účtu neprojde kontrolou. Nespletla se v něm číslice?' };
    }

    const bban = `${bank}${prefix}${number}`;
    // CZ = 12 35, kontrolní číslice podle ISO 13616 (mod 97).
    const check = 98 - mod97(`${bban}123500`);
    const iban = `CZ${pad(check)}${bban}`;
    const prefixShort = prefix.replace(/^0+/, '');
    const numberShort = number.replace(/^0+/, '');
    return { iban, account: `${prefixShort ? `${prefixShort}-` : ''}${numberShort}/${bank}` };
  };

  const updateAccountHint = () => {
    const parsed = parseAccount(settingsForm.elements.account_number.value);
    accountHint.dataset.state = parsed.error ? 'error' : '';
    if (parsed.error) {
      accountHint.textContent = parsed.error;
    } else if (parsed.empty) {
      accountHint.textContent = 'IBAN pro QR kód se z čísla účtu spočítá sám.';
    } else {
      accountHint.textContent = `IBAN pro QR kód: ${formatIban(parsed.iban)}`;
    }
    return parsed;
  };

  settingsForm.elements.account_number.addEventListener('input', updateAccountHint);

  const fillSettingsForm = () => {
    if (!settings) {
      return;
    }
    const elements = settingsForm.elements;
    elements.orders_enabled.checked = Boolean(settings.orders_enabled);
    elements.account_number.value = settings.account_number || '';
    elements.account_name.value = settings.account_name || '';
    elements.preset_amounts.value = (settings.preset_amounts || []).join(', ');
    elements.min_amount.value = String(settings.min_amount);
    elements.max_amount.value = String(settings.max_amount);
    elements.validity_months.value = String(settings.validity_months);
    updateAccountHint();
  };

  const parsePresets = (raw) => {
    const parts = String(raw || '').split(/[,;]+/).map((part) => part.replace(/[\s.]|kč/gi, '')).filter(Boolean);
    const values = [];
    for (const part of parts) {
      if (!/^\d+$/.test(part)) {
        return { error: `„${part}“ není celé číslo. Částky oddělte čárkou, třeba 500, 1000, 1500.` };
      }
      const value = Number(part);
      if (value < 1 || value > 100000) {
        return { error: 'Každá částka musí být od 1 do 100 000 Kč.' };
      }
      if (!values.includes(value)) {
        values.push(value);
      }
    }
    if (values.length > 8) {
      return { error: 'Částek k výběru může být nejvýš 8.' };
    }
    return { values: values.sort((left, right) => left - right) };
  };

  settingsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const elements = settingsForm.elements;

    const account = updateAccountHint();
    if (account.error) {
      setStatus(settingsStatus, account.error, 'error');
      elements.account_number.focus();
      return;
    }

    const presets = parsePresets(elements.preset_amounts.value);
    if (presets.error) {
      setStatus(settingsStatus, presets.error, 'error');
      elements.preset_amounts.focus();
      return;
    }

    const minAmount = Number(elements.min_amount.value);
    const maxAmount = Number(elements.max_amount.value);
    const validity = Number(elements.validity_months.value);

    if (!Number.isInteger(minAmount) || !Number.isInteger(maxAmount) || minAmount < 1 || maxAmount > 100000) {
      setStatus(settingsStatus, 'Vlastní částka musí být celé číslo od 1 do 100 000 Kč.', 'error');
      elements.min_amount.focus();
      return;
    }
    if (minAmount > maxAmount) {
      setStatus(settingsStatus, 'Nejnižší vlastní částka nemůže být vyšší než nejvyšší.', 'error');
      elements.min_amount.focus();
      return;
    }
    if (!Number.isInteger(validity) || validity < 1 || validity > 60) {
      setStatus(settingsStatus, 'Platnost poukazu musí být od 1 do 60 měsíců.', 'error');
      elements.validity_months.focus();
      return;
    }

    const payload = {
      orders_enabled: elements.orders_enabled.checked,
      account_number: account.account || '',
      iban: account.iban || '',
      account_name: elements.account_name.value.trim().replace(/\s+/g, ' ').slice(0, 35),
      preset_amounts: presets.values,
      min_amount: minAmount,
      max_amount: maxAmount,
      validity_months: validity
    };

    settingsSubmit.disabled = true;
    setStatus(settingsStatus, 'Ukládám…');

    const { data, error } = await client
      .from('voucher_settings')
      .update(payload)
      .eq('id', true)
      .select('*')
      .single();

    settingsSubmit.disabled = false;

    if (error || !data) {
      setStatus(settingsStatus, `Nastavení se nepodařilo uložit: ${error ? error.message : 'chybí řádek nastavení'}`, 'error');
      return;
    }

    settings = data;
    renderAll({ withSettings: true });

    const anyAvailable = templates.some((template) => template.available);
    if (settings.orders_enabled && !anyAvailable) {
      setStatus(settingsStatus, 'Uloženo. Objednávky ale zatím nepoběží — žádný motiv se nenabízí k objednání.', 'success');
    } else {
      setStatus(settingsStatus, 'Nastavení je uložené a na webu platí hned.', 'success');
    }
  });

  /* ---------------------------------------------------------------
     Klávesnice a spuštění
     --------------------------------------------------------------- */

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') {
      return;
    }
    if (!templateModal.hidden) {
      closeTemplate();
    } else if (!orderModal.hidden) {
      closeOrder();
    }
  });

  admin.onAdminReady((supabaseClient) => {
    client = supabaseClient;
    loadAll();
  });
})();
