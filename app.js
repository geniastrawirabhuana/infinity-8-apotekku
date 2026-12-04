const WHATSAPP_ADMIN_NUMBER = '';
const EVENT_LOCATION_URL = '';
const VIDEO_URLS = {
  'Our Journey': '',
  'Management Message': '',
  'Charity for Humanity': ''
};

const navigation = document.querySelector('#site-nav');
const openInvitationButton = document.querySelector('#open-invitation');
const coverScrollCue = document.querySelector('.scroll-cue');
const invitationSection = document.querySelector('#undangan');
const invitationHeading = document.querySelector('#invitation-title');
const gatedSections = [...document.querySelectorAll('main section:not(#cover)')];
let invitationIsOpen = false;
let invitationOpening = false;

const parseInvitationRoute = (hash) => {
  const match = hash.match(/^#\/undangan\/([A-Za-z\d._-]{1,4096})(?:\/([A-Za-z][A-Za-z\d_-]*))?$/);
  return match ? { token: match[1], sectionId: match[2] || null } : null;
};
const initialInvitationRoute = parseInvitationRoute(window.location.hash);
const invitationToken = initialInvitationRoute?.token || '';
const safeSearchParams = new URLSearchParams(window.location.search);
safeSearchParams.delete('tamu');
const safeSearch = safeSearchParams.toString();
const safeHash = invitationToken ? window.location.hash : '';
const safeInitialUrl = `${window.location.pathname}${safeSearch ? `?${safeSearch}` : ''}${safeHash}`;

// A token route is retained for refresh and sharing; plain section hashes are
// removed so they cannot bypass the opening gate. Legacy plaintext guest names
// in query strings are discarded and never used for personalization.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
if (window.location.pathname + window.location.search + window.location.hash !== safeInitialUrl) history.replaceState(history.state, '', safeInitialUrl);
window.scrollTo(0, 0);
gatedSections.forEach((section) => { section.inert = true; });
coverScrollCue.inert = true;

openInvitationButton.addEventListener('click', () => {
  if (invitationIsOpen || invitationOpening) return;
  invitationOpening = true;
  openInvitationButton.classList.add('is-opening');
  document.querySelector('#cover').classList.add('is-opening');
  window.setTimeout(() => {
    invitationIsOpen = true;
    invitationOpening = false;
    openInvitationButton.classList.remove('is-opening');
    document.querySelector('#cover').classList.remove('is-opening');
    document.documentElement.classList.remove('invitation-gate-closed');
    gatedSections.forEach((section) => { section.inert = false; });
    coverScrollCue.inert = false;
    navigation.inert = false;
    navigation.hidden = false;

    beginNavigationScroll('undangan');
    requestAnimationFrame(() => {
      invitationSection.scrollIntoView({ behavior: motionPreference.matches ? 'auto' : 'smooth', block: 'start' });
      invitationHeading.setAttribute('tabindex', '-1');
      invitationHeading.focus({ preventScroll: true });
    });
  }, motionPreference.matches ? 0 : 480);
});

const navigationLinks = [...navigation.querySelectorAll('a[href^="#"]')];
const navigationGroups = {
  undangan: 'cover',
  rundown: 'informasi',
  lokasi: 'informasi',
  penutup: 'rsvp'
};
const sectionHashFor = (sectionId) => invitationToken ? `#/undangan/${invitationToken}/${sectionId}` : `#${sectionId}`;
const setActiveNavigation = (sectionId) => {
  const activeSectionId = navigationGroups[sectionId] || sectionId;
  if (activeNavigationId === activeSectionId) return;
  activeNavigationId = activeSectionId;
  navigationLinks.forEach((link) => {
    if (link.hash === `#${activeSectionId}`) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
};

const navigableSections = [...document.querySelectorAll('main section[id], .site-footer[id]')];
let activeNavigationId = null;
let navigationScrollInProgress = false;
let navigationScrollTimer = 0;
let navigationScrollFrame = 0;

const resolveVisibleSectionId = () => {
  const readingLine = window.innerHeight * 0.4;
  let currentSection = navigableSections[0];
  navigableSections.forEach((section) => {
    if (section.hidden || section.getBoundingClientRect().top > readingLine) return;
    currentSection = section;
  });
  return currentSection?.id || 'cover';
};

const syncActiveNavigation = () => setActiveNavigation(resolveVisibleSectionId());

function finishNavigationScroll() {
  if (!navigationScrollInProgress) return;
  navigationScrollInProgress = false;
  window.clearTimeout(navigationScrollTimer);
  navigationScrollTimer = 0;
  syncActiveNavigation();
}

function beginNavigationScroll(sectionId) {
  navigationScrollInProgress = true;
  setActiveNavigation(sectionId);
  window.clearTimeout(navigationScrollTimer);
  navigationScrollTimer = window.setTimeout(finishNavigationScroll, 8000);
}

const handleNavigationScroll = () => {
  if (navigationScrollInProgress) {
    window.clearTimeout(navigationScrollTimer);
    navigationScrollTimer = window.setTimeout(finishNavigationScroll, 600);
    if (!scrollFrameQueued) {
      scrollFrameQueued = true;
      window.requestAnimationFrame(updateScrollVisuals);
    }
    return;
  }
  if (navigationScrollFrame) return;
  navigationScrollFrame = window.requestAnimationFrame(() => {
    navigationScrollFrame = 0;
    syncActiveNavigation();
    updateScrollVisuals();
  });
};

const interruptNavigationScroll = () => {
  if (!navigationScrollInProgress) return;
  navigationScrollInProgress = false;
  window.clearTimeout(navigationScrollTimer);
  navigationScrollTimer = 0;
  syncActiveNavigation();
};

navigationLinks.forEach((link) => {
  link.addEventListener('click', (event) => {
    const sectionId = link.hash.slice(1);
    const targetSection = document.getElementById(sectionId);
    if (!targetSection) return;
    event.preventDefault();
    const nextHash = sectionHashFor(sectionId);
    if (window.location.hash !== nextHash) {
      history.pushState(history.state, '', `${window.location.pathname}${window.location.search}${nextHash}`);
    }
    beginNavigationScroll(sectionId);
    targetSection.scrollIntoView({ behavior: motionPreference.matches ? 'auto' : 'smooth', block: 'start' });
  });
});

document.addEventListener('click', (event) => {
  if (!invitationIsOpen || !(event.target instanceof Element)) return;
  const link = event.target.closest('a[href^="#"]');
  if (!link || link.closest('#site-nav')) return;
  const sectionId = link.hash.slice(1);
  const targetSection = document.getElementById(sectionId);
  if (!targetSection) return;
  event.preventDefault();
  const nextHash = sectionHashFor(sectionId);
  if (window.location.hash !== nextHash) history.pushState(history.state, '', `${window.location.pathname}${window.location.search}${nextHash}`);
  beginNavigationScroll(sectionId);
  targetSection.scrollIntoView({ behavior: motionPreference.matches ? 'auto' : 'smooth', block: 'start' });
});

window.addEventListener('popstate', () => {
  const invitationRoute = parseInvitationRoute(window.location.hash);
  const sectionId = invitationRoute ? (invitationRoute.sectionId || 'cover') : window.location.hash.slice(1);
  const targetSection = document.getElementById(sectionId);
  if (!targetSection || !invitationIsOpen) {
    syncActiveNavigation();
    return;
  }
  beginNavigationScroll(sectionId);
  targetSection.scrollIntoView({ behavior: motionPreference.matches ? 'auto' : 'smooth', block: 'start' });
});

setActiveNavigation('cover');
window.addEventListener('wheel', interruptNavigationScroll, { passive: true });
window.addEventListener('touchstart', interruptNavigationScroll, { passive: true });
window.addEventListener('pointerdown', interruptNavigationScroll, { passive: true });
window.addEventListener('keydown', (event) => {
  if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ', 'Spacebar'].includes(event.key)) {
    interruptNavigationScroll();
  }
});

const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const coverSection = document.querySelector('#cover');
const heroArtLayer = document.querySelector('.hero-art-layer');
let scrollFrameQueued = false;
const updateScrollVisuals = () => {
  if (heroArtLayer) {
    const coverIsVisible = coverSection.getBoundingClientRect().bottom > 0;
    const parallax = !motionPreference.matches && coverIsVisible ? Math.min(window.scrollY * 0.08, 32) : 0;
    heroArtLayer.style.setProperty('--hero-parallax', `${parallax}px`);
  }
  scrollFrameQueued = false;
};
window.addEventListener('scroll', handleNavigationScroll, { passive: true });
updateScrollVisuals();

const revealItems = [
  ...document.querySelectorAll('.cover-copy > *, .cover-art, .section-heading, .invitation-card, .event-card, .event-detail, .countdown-card, .video-card, .charity-copy, .timeline-item, .building-placeholder, .location-card, #rsvp .rsvp-wrap, .site-footer .brand-footer, .site-footer .footer-message, .site-footer .footer-meta, .site-footer small')
];

revealItems.forEach((item) => {
  item.classList.add('reveal');
  if (item.matches('.cover-copy > *')) item.classList.add('reveal-up');
  const siblingIndex = [...item.parentElement.children].indexOf(item);
  const delay = item.matches('.cover-copy > *')
    ? 160 + siblingIndex * 140
    : item.matches('.timeline-item')
      ? Math.min(siblingIndex * 60, 300)
      : Math.min(siblingIndex * 55, 220);
  item.style.setProperty('--reveal-delay', `${delay}ms`);
});
document.documentElement.classList.add('motion-enhanced');

const revealSections = [...document.querySelectorAll('.section, .site-footer')];
if (motionPreference.matches || !('IntersectionObserver' in window)) {
  revealItems.forEach((item) => item.classList.add('is-visible'));
  revealSections.forEach((section) => section.classList.add('is-visible'));
} else {
  const revealObserver = new IntersectionObserver((entries, observer) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.classList.add('is-visible');
      observer.unobserve(entry.target);
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });

  [...revealItems, ...revealSections].forEach((item) => revealObserver.observe(item));
}

motionPreference.addEventListener?.('change', (event) => {
  if (!event.matches) return;
  revealItems.forEach((item) => item.classList.add('is-visible'));
  revealSections.forEach((section) => section.classList.add('is-visible'));
});

const videoModal = document.querySelector('#video-modal');
const videoModalTitle = document.querySelector('#video-modal-title');
const videoModalPlayer = document.querySelector('#video-modal-player');
const videoModalPreview = videoModal.querySelector('.video-modal-preview');
let modalCloseTimer = 0;
const closeVideoModal = () => {
  if (!videoModal.open || modalCloseTimer) return;
  videoModalPlayer.pause();
  if (motionPreference.matches) {
    videoModal.close();
    return;
  }
  videoModal.classList.add('is-closing');
  modalCloseTimer = window.setTimeout(() => {
    modalCloseTimer = 0;
    videoModal.close();
  }, 180);
};
document.querySelector('#video-modal-close').addEventListener('click', closeVideoModal);
videoModal.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeVideoModal();
});
videoModal.addEventListener('close', () => {
  window.clearTimeout(modalCloseTimer);
  modalCloseTimer = 0;
  videoModal.classList.remove('is-closing');
  videoModalPlayer.pause();
  videoModalPlayer.removeAttribute('src');
  videoModalPlayer.load();
  videoModalPlayer.hidden = true;
  videoModalPreview.hidden = false;
  document.querySelectorAll('.video-card.is-active').forEach((card) => {
    card.classList.remove('is-active');
    card.setAttribute('aria-pressed', 'false');
  });
});
videoModal.addEventListener('click', (event) => {
  if (event.target === videoModal) closeVideoModal();
});

document.querySelectorAll('.video-card').forEach((card) => {
  const activate = () => {
    document.querySelectorAll('.video-card').forEach((otherCard) => {
      if (otherCard === card) return;
      otherCard.classList.remove('is-active');
      otherCard.setAttribute('aria-pressed', 'false');
    });
    card.setAttribute('aria-pressed', 'true');
    const title = card.querySelector('h3').textContent;
    videoModalTitle.textContent = title;
    const videoUrl = VIDEO_URLS[title]?.trim() || '';
    videoModalPlayer.pause();
    videoModalPlayer.removeAttribute('src');
    videoModalPlayer.load();
    videoModalPlayer.hidden = !videoUrl;
    videoModalPreview.hidden = Boolean(videoUrl);
    if (videoUrl) videoModalPlayer.src = videoUrl;
    videoModal.classList.remove('is-closing');
    if (!videoModal.open) videoModal.showModal();
  };
  card.setAttribute('role', 'button');
  card.setAttribute('tabindex', '0');
  card.setAttribute('aria-pressed', 'false');
  card.setAttribute('aria-haspopup', 'dialog');
  card.addEventListener('click', activate);
  card.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    activate();
  });
});

const guestNameTargets = [document.querySelector('#guest-name'), document.querySelector('#cover-guest-name')];
const rsvpNameInput = document.querySelector('#rsvp-name');
let resolvedGuest = false;
const setGuestName = (name) => {
  guestNameTargets.forEach((target) => { target.textContent = name; });
  resolvedGuest = true;
  if (rsvpReady) rsvpSubmit.disabled = false;
};

async function resolveGuestFromToken(token) {
  try {
    const response = await fetch('/api/invitations/resolve', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    });
    if (!response.ok) return;
    const result = await response.json();
    if (result?.valid === true && typeof result.guest?.name === 'string') {
      const name = result.guest.name.trim();
      if (name && Array.from(name).length <= 80) {
        setGuestName(name);
        void loadMyRsvp();
      }
    }
  } catch {
    // Network and invalid-token failures intentionally fall back to the public invite.
  }
}
if (invitationToken) void resolveGuestFromToken(invitationToken);

// No start time is confirmed. Count down to the start of 30 Dec 2026 in WITA (UTC+08:00).
const eventDate = Date.parse('2026-12-30T00:00:00+08:00');
const countdownDays = document.querySelector('#countdown-days');
const countdownHours = document.querySelector('#countdown-hours');
const countdownMinutes = document.querySelector('#countdown-minutes');
const countdownSeconds = document.querySelector('#countdown-seconds');
const countdownClock = document.querySelector('#countdown-clock');
const countdownAnimations = new WeakMap();
let countdownIsVisible = false;
if ('IntersectionObserver' in window) {
  const countdownVisibility = new IntersectionObserver(([entry]) => {
    countdownIsVisible = entry.isIntersecting;
  });
  countdownVisibility.observe(document.querySelector('.countdown-card'));
} else {
  countdownIsVisible = true;
}
const updateCountdownNumber = (element, value) => {
  if (element.textContent === value) return;
  const wasInitialized = element.textContent !== '--';
  element.textContent = value;
  if (!wasInitialized || motionPreference.matches || !countdownIsVisible || document.visibilityState !== 'visible' || typeof element.animate !== 'function') return;
  countdownAnimations.get(element)?.cancel();
  countdownAnimations.set(element, element.animate([
    { opacity: .55, transform: 'translateY(5px)' },
    { opacity: 1, transform: 'translateY(0)' }
  ], { duration: 240, easing: 'ease-out' }));
};
const updateCountdown = () => {
  const remainingSeconds = Math.max(0, Math.floor((eventDate - Date.now()) / 1000));
  const days = Math.floor(remainingSeconds / 86_400);
  const hours = Math.floor((remainingSeconds % 86_400) / 3_600);
  const minutes = Math.floor((remainingSeconds % 3_600) / 60);
  const seconds = remainingSeconds % 60;
  updateCountdownNumber(countdownDays, String(days).padStart(2, '0'));
  updateCountdownNumber(countdownHours, String(hours).padStart(2, '0'));
  updateCountdownNumber(countdownMinutes, String(minutes).padStart(2, '0'));
  updateCountdownNumber(countdownSeconds, String(seconds).padStart(2, '0'));
  const clockText = `${String(hours).padStart(2, '0')} JAM · ${String(minutes).padStart(2, '0')} MENIT · ${String(seconds).padStart(2, '0')} DETIK`;
  if (countdownClock.textContent !== clockText) countdownClock.textContent = clockText;
};
updateCountdown();
window.setInterval(updateCountdown, 1000);

const locationDirections = document.querySelector('#location-directions');
const isValidMapsUrl = (() => {
  if (!EVENT_LOCATION_URL.trim()) return false;
  try {
    const url = new URL(EVENT_LOCATION_URL);
    return url.protocol === 'https:' && (url.hostname === 'maps.google.com' || url.hostname === 'www.google.com' || url.hostname === 'google.com');
  } catch {
    return false;
  }
})();
locationDirections.disabled = !isValidMapsUrl;
locationDirections.addEventListener('click', () => {
  if (isValidMapsUrl) window.open(EVENT_LOCATION_URL, '_blank', 'noopener,noreferrer');
});

const form = document.querySelector('#rsvp-form');
const attendance = document.querySelector('#attendance');
const guestCount = document.querySelector('#guest-count');
const noGuestsOption = guestCount.querySelector('option[value="0"]');
const messageInput = document.querySelector('#rsvp-message');
const messageLabel = document.querySelector('#guestbook-message-label');
const messageCounter = document.querySelector('#message-counter');
const rsvpStatus = document.querySelector('#rsvp-status');
const rsvpSubmit = document.querySelector('#rsvp-submit');
const whatsappConfigNote = document.querySelector('#whatsapp-config-note');
const guestbookList = document.querySelector('#guestbook-list');
const guestbookTotal = document.querySelector('#guestbook-total');
const guestbookMore = document.querySelector('#guestbook-more');
const guestbookLoading = document.querySelector('#guestbook-loading');
let rsvpReady = false;
function createClientUuid() {
  const secureCrypto = window.crypto;
  if (secureCrypto && typeof secureCrypto.randomUUID === 'function') {
    return secureCrypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (secureCrypto && typeof secureCrypto.getRandomValues === 'function') {
    secureCrypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
let idempotencyKey = createClientUuid();
const submissionId = createClientUuid();
let guestbookCursor = null;
let guestbookBusy = false;
let guestbookDone = false;
let guestbookSeen = new Set();
let guestbookStarted = false;

const contactNumber = WHATSAPP_ADMIN_NUMBER.trim();
if (/^\d{8,15}$/.test(contactNumber)) {
  const link = document.createElement('a');
  link.href = `https://wa.me/${contactNumber}`;
  link.textContent = 'Hubungi panitia melalui WhatsApp';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  whatsappConfigNote.append(link);
} else {
  whatsappConfigNote.textContent = 'Kontak WhatsApp panitia belum dikonfigurasi.';
}

function syncGuestCount() {
  const absent = attendance.value === 'Tidak Hadir';
  noGuestsOption.hidden = !absent;
  noGuestsOption.disabled = !absent;
  guestCount.disabled = absent;
  guestCount.required = !absent;
  guestCount.value = absent ? '0' : guestCount.value === '0' ? '' : guestCount.value;
}
attendance.addEventListener('change', syncGuestCount);
messageInput.addEventListener('input', () => {
  messageCounter.textContent = `${Array.from(messageInput.value).length} / ${messageInput.maxLength} karakter`;
});

async function loadMyRsvp() {
  if (!invitationToken || !resolvedGuest) return;
  try {
    const response = await fetch('/api/rsvp/me', { headers: { Authorization: `Bearer ${invitationToken}`, 'X-RSVP-Submission-Id': submissionId }, cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!response.ok) return;
    const state = await response.json();
    attendance.value = state.attendance === 'attending' ? 'Hadir' : state.attendance === 'not_attending' ? 'Tidak Hadir' : '';
    syncGuestCount();
    if (state.attendance === 'attending' && [1, 2, 3].includes(state.guestCount)) guestCount.value = String(state.guestCount);
  } catch { /* The invitation remains readable while RSVP is unavailable. */ }
}

async function loadGuestbookConfig() {
  try {
    const response = await fetch('/api/guestbook/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('unavailable');
    const config = await response.json();
    rsvpReady = true;
    messageInput.maxLength = Math.min(500, Number(config.maxMessageLength) || 500);
    messageLabel.hidden = !config.guestbookEnabled;
    messageCounter.hidden = !config.guestbookEnabled;
    messageInput.disabled = !config.guestbookEnabled;
    messageCounter.textContent = `0 / ${messageInput.maxLength} karakter`;
    rsvpSubmit.disabled = false;
    rsvpStatus.textContent = '';
    if (!config.guestbookEnabled && messageInput.value) rsvpStatus.textContent = 'Pengiriman ucapan sedang dinonaktifkan. Teks ucapan Anda tidak akan dikirim; RSVP tetap tersedia.';
  } catch {
    rsvpReady = false;
    rsvpSubmit.disabled = true;
    rsvpStatus.textContent = 'Konfirmasi belum dapat disimpan. Silakan coba lagi nanti atau hubungi panitia.';
  }
}
void loadGuestbookConfig();
if ('IntersectionObserver' in window) {
  const rsvpConfigObserver = new IntersectionObserver(([entry]) => {
    guestbookSectionVisible = entry.isIntersecting;
    if (!entry.isIntersecting) return;
    void loadGuestbookConfig();
    if (!guestbookStarted) { guestbookStarted = true; void loadGuestbook(); }
    void refreshGuestbookLatest();
    scheduleGuestbookPoll();
  });
  rsvpConfigObserver.observe(document.querySelector('#rsvp'));
} else { void loadGuestbookConfig(); guestbookStarted = true; void loadGuestbook(); }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void loadGuestbookConfig();
    if (guestbookSectionVisible) { void refreshGuestbookLatest(); scheduleGuestbookPoll(); }
  } else if (guestbookPollTimer) {
    window.clearTimeout(guestbookPollTimer);
    guestbookPollTimer = 0;
  }
});

let guestbookTimeFormatter;
try {
  guestbookTimeFormatter = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Makassar' });
} catch {
  guestbookTimeFormatter = new Intl.DateTimeFormat('id-ID', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Makassar'
  });
}
let guestbookSectionVisible = false;
let guestbookPollTimer = 0;
let guestbookPollBackoff = 20_000;
let guestbookPollInFlight = false;

function createMessageCard(item) {
  const article = document.createElement('article');
  article.className = 'guestbook-card';
  const avatar = document.createElement('span');
  avatar.className = 'guestbook-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = Array.from(item.name.trim())[0]?.toLocaleUpperCase() || 'T';
  const heading = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = item.name;
  const time = document.createElement('time');
  time.dateTime = item.createdAt;
  time.textContent = guestbookTimeFormatter.format(new Date(item.createdAt)) + ' WITA';
  heading.append(name, time);
  const message = document.createElement('p');
  message.textContent = item.message;
  article.append(avatar, heading, message);
  return article;
}

async function loadGuestbook(reset = false) {
  if (guestbookBusy || (guestbookDone && !reset)) return;
  if (reset) {
    guestbookList.replaceChildren();
    guestbookSeen = new Set();
    guestbookCursor = null;
    guestbookDone = false;
  }
  guestbookBusy = true;
  guestbookLoading.hidden = false;
  guestbookMore.disabled = true;
  try {
    const url = new URL('/api/guestbook/messages', location.origin);
    if (guestbookCursor) url.searchParams.set('cursor', guestbookCursor);
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('unavailable');
    const page = await response.json();
    const cards = document.createDocumentFragment();
    for (const item of page.messages) {
      if (guestbookSeen.has(item.id)) continue;
      guestbookSeen.add(item.id);
      cards.append(createMessageCard(item));
    }
    guestbookList.append(cards);
    guestbookTotal.textContent = `${page.total} ucapan`;
    guestbookCursor = page.nextCursor;
    guestbookDone = !page.nextCursor;
    if (!guestbookSeen.size) guestbookList.textContent = 'Jadilah yang pertama memberikan doa dan harapan terbaik untuk ApotekKU.';
    guestbookMore.hidden = guestbookDone;
  } catch {
    if (!guestbookSeen.size) guestbookList.textContent = 'Ucapan sementara tidak dapat dimuat.';
    guestbookMore.hidden = false;
  } finally {
    guestbookBusy = false;
    guestbookLoading.hidden = true;
    guestbookMore.disabled = false;
  }
}
async function refreshGuestbookLatest() {
  if (guestbookPollInFlight || guestbookBusy || !guestbookSectionVisible || document.visibilityState !== 'visible') return;
  guestbookPollInFlight = true;
  try {
    const response = await fetch(new URL('/api/guestbook/messages', location.origin), { cache: 'no-store' });
    if (!response.ok) throw new Error('unavailable');
    const page = await response.json();
    const fresh = page.messages.filter((item) => !guestbookSeen.has(item.id));
    if (fresh.length) {
      const cards = document.createDocumentFragment();
      fresh.slice().reverse().forEach((item) => { guestbookSeen.add(item.id); cards.prepend(createMessageCard(item)); });
      guestbookList.prepend(cards);
    }
    guestbookTotal.textContent = `${page.total} ucapan`;
    guestbookPollBackoff = 20_000;
  } catch { guestbookPollBackoff = Math.min(120_000, Math.round(guestbookPollBackoff * 1.5)); }
  finally { guestbookPollInFlight = false; scheduleGuestbookPoll(); }
}
function scheduleGuestbookPoll() {
  if (guestbookPollTimer) window.clearTimeout(guestbookPollTimer);
  if (!guestbookSectionVisible || document.visibilityState !== 'visible') return;
  guestbookPollTimer = window.setTimeout(() => { guestbookPollTimer = 0; void refreshGuestbookLatest(); }, guestbookPollBackoff);
}
guestbookMore.addEventListener('click', () => { void loadGuestbook(); });
guestbookList.addEventListener('scroll', () => {
  if (guestbookList.scrollTop + guestbookList.clientHeight >= guestbookList.scrollHeight - 120) void loadGuestbook();
}, { passive: true });

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!rsvpReady) {
    rsvpStatus.textContent = 'Konfirmasi belum dapat disimpan. Silakan coba lagi nanti.';
    return;
  }
  if (!form.reportValidity()) return;
  rsvpSubmit.disabled = true;
  rsvpStatus.textContent = 'Menyimpan konfirmasi…';
  try {
    const response = await fetch('/api/rsvp', {
      method: 'POST', cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(invitationToken ? { token: invitationToken } : {}), name: rsvpNameInput.value,
        submissionId, attendance: attendance.value === 'Hadir' ? 'attending' : 'not_attending',
        guestCount: attendance.value === 'Hadir' ? Number(guestCount.value) : 0, message: messageInput.disabled ? '' : messageInput.value,
        idempotencyKey })
    });
    const result = await response.json();
    if (!response.ok || !result.saved) {
      rsvpStatus.textContent = result.error || 'Konfirmasi belum tersimpan. Silakan coba lagi.';
      return;
    }
    idempotencyKey = createClientUuid();
    messageInput.value = '';
    messageInput.dispatchEvent(new Event('input'));
    rsvpStatus.textContent = result.publication === 'published'
      ? 'Terima kasih! Konfirmasi kehadiran Anda telah tersimpan dan ucapan Anda telah ditampilkan.'
      : result.publication === 'pending'
        ? 'Terima kasih! Konfirmasi kehadiran Anda telah tersimpan. Ucapan Anda akan ditampilkan setelah mendapat persetujuan panitia.'
        : 'Terima kasih! Konfirmasi kehadiran Anda telah berhasil disimpan.';
    if (result.publication === 'published') void loadGuestbook(true);
  } catch {
    rsvpStatus.textContent = 'Konfirmasi belum tersimpan. Silakan coba lagi atau hubungi panitia.';
  } finally {
    rsvpSubmit.disabled = false;
  }
});
