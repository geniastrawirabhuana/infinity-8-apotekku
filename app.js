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
  success: 'rsvp',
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

const DEFAULT_GUEST_NAME = 'Tamu Undangan';
const guestNameTargets = [document.querySelector('#guest-name'), document.querySelector('#cover-guest-name')];
const rsvpNameInput = document.querySelector('#rsvp-name');
let rsvpNameEdited = false;
const setGuestName = (name) => {
  guestNameTargets.forEach((target) => { target.textContent = name; });
  if (!rsvpNameEdited) rsvpNameInput.value = name;
};
setGuestName(DEFAULT_GUEST_NAME);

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
      if (name && Array.from(name).length <= 80) setGuestName(name);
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
const successState = document.querySelector('#success');
const whatsappLink = document.querySelector('#whatsapp-link');
const nameInput = document.querySelector('#rsvp-name');
const whatsappConfigNote = document.querySelector('#whatsapp-config-note');
const configuredNumber = WHATSAPP_ADMIN_NUMBER.trim();
if (!configuredNumber) {
  whatsappConfigNote.textContent = 'Kontak WhatsApp panitia belum dikonfigurasi. Formulir tetap dapat digunakan untuk uji validasi.';
} else if (!/^\d{8,15}$/.test(configuredNumber)) {
  whatsappConfigNote.textContent = 'Format nomor WhatsApp panitia belum valid. Pesan belum dapat dikirim.';
} else {
  whatsappConfigNote.textContent = 'Pesan akan disiapkan di WhatsApp dan perlu Anda kirim sendiri.';
}

attendance.addEventListener('change', () => {
  const isNotAttending = attendance.value === 'Tidak Hadir';
  noGuestsOption.hidden = !isNotAttending;
  noGuestsOption.disabled = !isNotAttending;
  guestCount.disabled = isNotAttending;
  guestCount.required = !isNotAttending;
  guestCount.value = isNotAttending ? '0' : '';
  guestCount.setCustomValidity('');
});

nameInput.addEventListener('input', () => {
  rsvpNameEdited = true;
  nameInput.setCustomValidity(nameInput.value.trim() ? '' : 'Masukkan nama tamu.');
});

guestCount.addEventListener('change', () => {
  const attendingWithNoGuests = attendance.value === 'Hadir' && guestCount.value === '0';
  guestCount.setCustomValidity(attendingWithNoGuests ? 'Pilih minimal 1 tamu untuk konfirmasi hadir.' : '');
});

function createRsvpMessage({ name, status, guests, note }) {
  return [
    'KONFIRMASI KEHADIRAN',
    'INFINITY 8 — ApotekKU',
    '',
    `Nama: ${name}`,
    `Kehadiran: ${status}`,
    `Jumlah tamu: ${guests}`,
    `Pesan: ${note || '-'}`,
    '',
    'Terima kasih.'
  ].join('\n');
}

function setSuccessState(title, message, whatsappUrl = '') {
  document.querySelector('#success-title').textContent = title;
  document.querySelector('#success-message').textContent = message;
  whatsappLink.hidden = !whatsappUrl;
  if (whatsappUrl) whatsappLink.href = whatsappUrl;
  successState.hidden = false;
  successState.classList.add('is-visible');
  beginNavigationScroll('success');
  successState.scrollIntoView({ behavior: motionPreference.matches ? 'auto' : 'smooth', block: 'start' });
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  nameInput.setCustomValidity(nameInput.value.trim() ? '' : 'Masukkan nama tamu.');
  if (attendance.value === 'Hadir' && guestCount.value === '0') {
    guestCount.setCustomValidity('Pilih minimal 1 tamu untuk konfirmasi hadir.');
  }
  if (!form.reportValidity()) return;

  const formData = new FormData(form);
  const name = Array.from(String(formData.get('name') || '').trim()).slice(0, 80).join('');
  const status = String(formData.get('attendance') || '');
  const guests = status === 'Tidak Hadir' ? '0' : String(guestCount.value);
  const note = String(formData.get('message') || '').trim();
  const message = createRsvpMessage({ name, status, guests, note });
  const adminNumber = configuredNumber;

  form.hidden = true;
  if (!adminNumber) {
    setSuccessState('Pesan berhasil disiapkan', 'Kontak konfirmasi panitia belum dikonfigurasi. Pesan belum dikirim. Silakan kembali untuk meninjau atau mengubah isian.');
    return;
  }
  if (!/^\d{8,15}$/.test(adminNumber)) {
    setSuccessState('Pesan belum dapat dibuka', 'Format nomor WhatsApp panitia belum valid. Pesan belum dikirim.');
    return;
  }

  const whatsappUrl = `https://wa.me/${adminNumber}?text=${encodeURIComponent(message)}`;
  setSuccessState('Pesan disiapkan di WhatsApp', 'WhatsApp terbuka dengan pesan yang sudah disiapkan. Tinjau lalu tekan Kirim sendiri; konfirmasi belum diterima panitia.', whatsappUrl);
  window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
});

document.querySelector('#back-home').addEventListener('click', () => {
  successState.hidden = true;
  form.hidden = false;
  guestCount.disabled = attendance.value === 'Tidak Hadir';
  guestCount.required = !guestCount.disabled;
  noGuestsOption.hidden = !guestCount.disabled;
  noGuestsOption.disabled = !guestCount.disabled;
  guestCount.setCustomValidity('');
  beginNavigationScroll('cover');
  document.querySelector('#cover').scrollIntoView({ behavior: motionPreference.matches ? 'auto' : 'smooth' });
});
