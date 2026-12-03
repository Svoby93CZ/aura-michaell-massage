/**
 * Katalog služeb
 *
 * Inicializace běží při prvním načtení i po každém přepnutí pohledu routerem.
 */
const initServiceCatalog = (signal) => {
  // Katalog sluzeb na msginfo.html.
  //
  // Karty se primarne nacitaji z tabulky `services` v Supabase, aby sly
  // spravovat z admin.html. Staticke HTML v msginfo.html zustava jako
  // zaloha: kdyz je JS vypnuty nebo databaze neodpovi, navstevnik uvidi
  // posledni rucne ulozenou verzi ceniku misto prazdne stranky.
  const serviceCatalog = document.querySelector('[data-service-catalog]');
  if (!serviceCatalog) {
    return;
  }

  const resultCount = document.getElementById('serviceResultsCount');
  const emptyState = document.getElementById('serviceEmptyState');
  const groups = Array.from(serviceCatalog.querySelectorAll('.svc2-group'));
  const chips = Array.from(serviceCatalog.querySelectorAll('[data-category-filter]'));

  const initialChip = chips.find((chip) => chip.classList.contains('is-active')) || chips[0];
  let activeCategory = initialChip ? (initialChip.dataset.categoryFilter || 'all').toLowerCase() : 'all';

  // Vychozi chip je v HTML oznaceny tridou, ale aria-pressed byva false.
  chips.forEach((chip) => {
    chip.setAttribute('aria-pressed', chip === initialChip ? 'true' : 'false');
  });

  /* -----------------------------------------------------------------
     Cely popis v bubline ("… více")
     ----------------------------------------------------------------- */
  // Popis je v karte zkraceny na dva radky (CSS line-clamp). Kde se text
  // nevejde, pribude na konec druheho radku odkaz "… více", ktery otevre
  // bublinu s celym textem. Kratke popisy odkaz nedostanou. Ctecky obrazovky
  // ctou cely text odstavce i bez bubliny - zkraceni je jen vizualni.
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let openBubble = null; // { bubble, trigger }

  const placeBubble = ({ bubble, trigger }) => {
    const rect = trigger.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const navBottom = document.querySelector('.primary-nav')?.getBoundingClientRect().bottom || 0;
    const width = bubble.offsetWidth;
    const height = bubble.offsetHeight;
    const gap = 12;

    // Primarne pod odkaz; nad nej jen kdyz dole neni misto a nahore ano.
    const fitsBelow = rect.bottom + gap + height <= window.innerHeight - 8;
    const fitsAbove = rect.top - gap - height >= navBottom + 8;
    const side = !fitsBelow && fitsAbove ? 'top' : 'bottom';

    const center = rect.left + rect.width / 2;
    const left = Math.min(Math.max(center - width / 2, 12), viewportWidth - width - 12);
    const top = side === 'top' ? rect.top - gap - height : rect.bottom + gap;

    bubble.dataset.side = side;
    bubble.style.left = `${left + window.scrollX}px`;
    bubble.style.top = `${top + window.scrollY}px`;
    bubble.style.setProperty('--arrow-x', `${Math.min(Math.max(center - left, 18), width - 18)}px`);
  };

  const closeBubble = ({ returnFocus = false } = {}) => {
    if (!openBubble) {
      return;
    }
    const { bubble, trigger } = openBubble;
    openBubble = null;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
    // Odchazejici bublina se jeste chvili animuje - id uvolnime hned pro dalsi.
    bubble.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
    bubble.removeAttribute('id');
    bubble.classList.remove('is-open');
    document.body.classList.remove('has-svc2-bubble');
    window.setTimeout(() => bubble.remove(), reduceMotion.matches ? 0 : 220);
    if (returnFocus) {
      trigger.focus();
    }
  };

  const openBubbleFor = (trigger, fromKeyboard) => {
    const card = trigger.closest('.svc2-card');
    const description = trigger.parentElement.querySelector('p');

    const bubble = document.createElement('div');
    bubble.className = 'svc2-bubble';
    bubble.id = 'svc2-bubble';
    bubble.setAttribute('role', 'dialog');
    bubble.setAttribute('aria-labelledby', 'svc2-bubble-title');

    const head = document.createElement('div');
    head.className = 'svc2-bubble__head';
    const title = document.createElement('p');
    title.className = 'svc2-bubble__title';
    title.id = 'svc2-bubble-title';
    title.textContent = card?.querySelector('h4')?.textContent.trim() || '';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'svc2-bubble__close';
    close.setAttribute('aria-label', 'Zavřít popis');
    close.textContent = '×';
    close.addEventListener('click', () => closeBubble({ returnFocus: true }));
    head.append(title, close);

    const text = document.createElement('p');
    text.className = 'svc2-bubble__text';
    text.textContent = description?.textContent.trim() || '';
    bubble.append(head, text);

    // Tabulator z bubliny ven ji zavre, at nezustane viset na strance.
    bubble.addEventListener('focusout', (event) => {
      if (openBubble?.bubble === bubble && !bubble.contains(event.relatedTarget) && event.relatedTarget !== trigger) {
        closeBubble();
      }
    });

    document.body.appendChild(bubble);
    trigger.setAttribute('aria-controls', bubble.id);
    trigger.setAttribute('aria-expanded', 'true');
    openBubble = { bubble, trigger };
    document.body.classList.add('has-svc2-bubble');
    placeBubble(openBubble);
    window.requestAnimationFrame(() => bubble.classList.add('is-open'));

    // Z klavesnice presuneme fokus do bubliny; dotyk a mys ho nechaji byt.
    if (fromKeyboard) {
      close.focus();
    }

    // Karta se po klepnuti o par pixelu zvedne (hover efekt) - sipku dorovname.
    window.setTimeout(() => {
      if (openBubble?.bubble === bubble) {
        placeBubble(openBubble);
      }
    }, 280);
  };

  const syncMoreButton = (description) => {
    const button = description.parentElement?.querySelector('.svc2-desc__more');
    if (!button) {
      return;
    }
    // Skryta karta (filtr) ma nulovou vysku, takze odkaz zmizi i s ni.
    button.hidden = description.scrollHeight <= description.clientHeight + 1;
    if (button.hidden && openBubble?.trigger === button) {
      closeBubble();
    }
  };

  const descriptionObserver = 'ResizeObserver' in window
    ? new ResizeObserver((entries) => entries.forEach((entry) => syncMoreButton(entry.target)))
    : null;

  const syncAllDescriptions = () => {
    serviceCatalog.querySelectorAll('.svc2-desc > p').forEach(syncMoreButton);
  };

  const enhanceDescriptions = () => {
    serviceCatalog.querySelectorAll('.svc2-card__body > p').forEach((description) => {
      const name = description.closest('.svc2-card')?.querySelector('h4')?.textContent.trim() || '';

      const wrap = document.createElement('div');
      wrap.className = 'svc2-desc';
      description.replaceWith(wrap);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'svc2-desc__more';
      button.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-label', `více – celý popis: ${name}`);
      const word = document.createElement('span');
      word.textContent = 'více';
      button.append('… ', word);
      // detail === 0: tlacitko spustila klavesnice (Enter/mezernik), ne klepnuti.
      button.addEventListener('click', (event) => {
        const wasOpen = openBubble?.trigger === button;
        closeBubble();
        if (!wasOpen) {
          openBubbleFor(button, event.detail === 0);
        }
      });

      wrap.append(description, button);
      if (descriptionObserver) {
        descriptionObserver.observe(description);
      } else {
        syncMoreButton(description);
      }
    });
  };

  document.addEventListener('pointerdown', (event) => {
    if (openBubble && !openBubble.bubble.contains(event.target) && !openBubble.trigger.contains(event.target)) {
      closeBubble();
    }
  }, { signal });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && openBubble) {
      closeBubble({ returnFocus: true });
    }
  }, { signal });

  window.addEventListener('resize', () => {
    if (openBubble) {
      placeBubble(openBubble);
    }
    if (!descriptionObserver) {
      syncAllDescriptions();
    }
  }, { signal });

  // Po nacteni pisma se text zalomi jinak, i kdyz vyska odstavce zustane.
  document.fonts?.ready.then(() => {
    if (!signal.aborted) {
      syncAllDescriptions();
    }
  });

  signal.addEventListener('abort', () => {
    descriptionObserver?.disconnect();
    closeBubble();
  }, { once: true });

  /* -----------------------------------------------------------------
     Filtrovani a razeni
     ----------------------------------------------------------------- */

  const currentCards = () => Array.from(serviceCatalog.querySelectorAll('.svc2-card'));

  const readCardValues = (card, index) => {
    card.dataset.originalIndex = String(index);
    card.dataset.durationValue = String(Number(card.dataset.duration || 0));

    const priceText = card.querySelector('.svc2-meta span:last-child')?.textContent || '';
    card.dataset.priceValue = String(Number(priceText.replace(/[^\d]/g, '')) || 0);
  };

  const updateFilters = () => {
    closeBubble();
    const cards = currentCards();
    cards.forEach(readCardValues);

    let visibleCards = 0;

    cards.forEach((card) => {
      const cardCategory = (card.dataset.category || '').trim().toLowerCase();
      const shouldShow = activeCategory === 'all' || cardCategory === activeCategory;

      card.hidden = !shouldShow;
      if (shouldShow) {
        visibleCards += 1;
      }
    });

    // Doporucene nahoru, pak podle ceny a nakonec podle poradi z databaze.
    const compareCards = (left, right) => {
      const leftRecommended = left.dataset.recommended === 'true' ? 1 : 0;
      const rightRecommended = right.dataset.recommended === 'true' ? 1 : 0;
      const leftPrice = Number(left.dataset.priceValue || 0);
      const rightPrice = Number(right.dataset.priceValue || 0);
      const leftIndex = Number(left.dataset.originalIndex || 0);
      const rightIndex = Number(right.dataset.originalIndex || 0);

      return rightRecommended - leftRecommended || leftPrice - rightPrice || leftIndex - rightIndex;
    };

    groups.forEach((group) => {
      const groupCards = Array.from(group.querySelectorAll('.svc2-card'));
      const visibleGroupCards = groupCards.filter((card) => !card.hidden);

      // Vizualni stagger animace pri kazde zmene filtru.
      visibleGroupCards
        .sort(compareCards)
        .forEach((card, index) => {
          card.style.order = String(index);
          card.classList.remove('is-entering');
          card.style.setProperty('--stagger-delay', `${Math.min(index * 26, 240)}ms`);
          // Force reflow to restart animation when filters change
          void card.offsetWidth;
          card.classList.add('is-entering');
        });

      groupCards
        .filter((card) => card.hidden)
        .forEach((card) => {
          card.style.order = '';
          card.classList.remove('is-entering');
          card.style.removeProperty('--stagger-delay');
        });

      group.hidden = visibleGroupCards.length === 0;
    });

    if (resultCount) {
      const label = visibleCards === 1 ? 'služba' : visibleCards >= 2 && visibleCards <= 4 ? 'služby' : 'služeb';
      resultCount.textContent = `${visibleCards} ${label}`;
    }
    if (emptyState) {
      emptyState.hidden = visibleCards > 0;
    }
  };

  chips.forEach((chip) => {
    chip.addEventListener('click', () => {
      activeCategory = (chip.dataset.categoryFilter || 'all').toLowerCase();
      chips.forEach((item) => {
        const isActive = item === chip;
        item.classList.toggle('is-active', isActive);
        item.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });
      updateFilters();
    });
  });

  /* -----------------------------------------------------------------
     Vykresleni karet z databaze
     ----------------------------------------------------------------- */

  const buildCard = (service) => {
    const article = document.createElement('article');
    article.className = 'svc2-card';
    article.dataset.category = service.category;
    article.dataset.duration = String(service.duration_minutes);
    article.dataset.name = service.slug || '';
    if (service.recommended) {
      article.dataset.recommended = 'true';
    }

    if (service.image_path) {
      const img = document.createElement('img');
      img.src = service.image_path;
      img.alt = service.image_alt || service.name;
      img.loading = 'lazy';
      article.appendChild(img);
    }

    const body = document.createElement('div');
    body.className = 'svc2-card__body';

    if (service.recommended && service.badge_text) {
      const badge = document.createElement('span');
      badge.className = 'svc2-card__badge';
      badge.textContent = service.badge_text;
      body.appendChild(badge);
    }

    const heading = document.createElement('h4');
    heading.textContent = service.name;
    body.appendChild(heading);

    if (service.description) {
      const description = document.createElement('p');
      description.textContent = service.description;
      body.appendChild(description);
    }

    const meta = document.createElement('div');
    meta.className = 'svc2-meta';
    const duration = document.createElement('span');
    duration.textContent = `${service.duration_minutes} min`;
    const price = document.createElement('span');
    price.textContent = `${new Intl.NumberFormat('cs-CZ').format(service.price_czk)} Kč`;
    meta.append(duration, price);
    body.appendChild(meta);

    if (service.reservio_url) {
      const link = document.createElement('a');
      link.href = service.reservio_url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Rezervovat';
      body.appendChild(link);
    }

    article.appendChild(body);
    return article;
  };

  const renderFromDatabase = (rows) => {
    const byCategory = new Map();
    rows.forEach((service) => {
      if (!byCategory.has(service.category)) {
        byCategory.set(service.category, []);
      }
      byCategory.get(service.category).push(service);
    });

    groups.forEach((group) => {
      const grid = group.querySelector('.svc2-grid');
      if (!grid) {
        return;
      }
      const rowsForGroup = byCategory.get(group.dataset.group) || [];
      grid.replaceChildren(...rowsForGroup.map(buildCard));
    });

    serviceCatalog.dataset.source = 'database';
    enhanceDescriptions();
  };

  const loadServices = async () => {
    if (!window.SUPABASE_CONFIG) {
      return false;
    }

    try {
      await window.ensureSupabase();
    } catch (error) {
      return false;
    }

    if (!window.supabase || signal.aborted) {
      return false;
    }

    const { url, anonKey } = window.SUPABASE_CONFIG;
    if (!url || !anonKey || url.includes('YOUR-PROJECT') || anonKey.includes('YOUR_SUPABASE')) {
      return false;
    }

    try {
      const client = window.getPublicSupabaseClient();
      const { data, error } = await client
        .from('services')
        .select('category, name, slug, description, duration_minutes, price_czk, image_path, image_alt, reservio_url, recommended, badge_text, sort_order')
        .eq('active', true)
        .order('sort_order', { ascending: true });

      // Prazdna odpoved by smazala cely cenik - radeji necháme staticke HTML.
      if (error || !data || !data.length) {
        return false;
      }

      renderFromDatabase(data);
      return true;
    } catch (error) {
      return false;
    }
  };

  // Nejdriv zobrazime staticky zaklad, pak ho tise nahradime daty z databaze.
  enhanceDescriptions();
  updateFilters();
  loadServices().then((loaded) => {
    if (loaded) {
      updateFilters();
    }
  });
};

(() => {
  const register =
    window.AuraView?.register ??
    ((init) =>
      document.addEventListener('DOMContentLoaded', () =>
        init(new AbortController().signal)
      ));

  register(initServiceCatalog);
})();
