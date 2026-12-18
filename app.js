const navigation = document.querySelector('#site-nav');
const openInvitationButton = document.querySelector('#open-invitation');
const coverScrollCue = document.querySelector('.scroll-cue');
const invitationSection = document.querySelector('#undangan');
const invitationHeading = document.querySelector('#invitation-title');
const gatedSections = [...document.querySelectorAll('main section:not(#cover)')];
let invitationIsOpen = false;
let invitationOpening = false;

const parseInvitationRoute = (hash) => {
  const shortMatch = hash.match(/^#\/undangan-short\/((?:[a-z0-9]+(?:-[a-z0-9]+)*|(?:[a-z0-9-]{1,48}-)?[A-Za-z0-9_-]{11}))(?:\/([A-Za-z][A-Za-z\d_-]*))?$/u);
  if (shortMatch) return { code: shortMatch[1], sectionId: shortMatch[2] || null };
  const match = hash.match(/^#\/undangan\/([A-Za-z\d._-]{1,4096})(?:\/([A-Za-z][A-Za-z\d_-]*))?$/);
  return match ? { token: match[1], sectionId: match[2] || null } : null;
};
const initialInvitationRoute = parseInvitationRoute(window.location.hash);
const invitationToken = initialInvitationRoute?.token || '';
const invitationCode = document.documentElement.dataset.invitationCode || initialInvitationRoute?.code || '';
const invitationType = document.documentElement.dataset.invitationType || (invitationCode ? 'legacy' : '');
const safeSearchParams = new URLSearchParams(window.location.search);
safeSearchParams.delete('tamu');
const safeSearch = safeSearchParams.toString();
const safeHash = invitationToken || invitationCode ? window.location.hash : '';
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
    openInvitationButton.hidden = true;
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
const sectionHashFor = (sectionId) => invitationToken ? `#/undangan/${invitationToken}/${sectionId}`
  : invitationCode ? `#/undangan-short/${invitationCode}/${sectionId}` : `#${sectionId}`;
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

let revealObserver = null;
function registerRevealItems(items) {
  items.filter(Boolean).forEach((item, index) => {
    if (item.dataset.motionRegistered === 'true') return;
    item.dataset.motionRegistered = 'true';
    item.classList.add('reveal');
    if (item.matches('.cover-copy > *')) item.classList.add('reveal-up');
    item.style.setProperty('--reveal-delay', `${Math.min(index * 70, 320)}ms`);
    if (motionPreference.matches || !revealObserver) item.classList.add('is-visible');
    else revealObserver.observe(item);
  });
}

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
  revealObserver = new IntersectionObserver((entries, observer) => {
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
const videoModalDescription = document.querySelector('#video-modal-description');
const videoModalPlayer = document.querySelector('#video-modal-player');
const videoModalFrame = document.querySelector('#video-modal-frame');
const videoModalLoading = document.querySelector('#video-modal-loading');
const videoModalPreview = videoModal.querySelector('.video-modal-preview');
const videoModalExternal = document.querySelector('#video-modal-external');
const videoGrid = document.querySelector('#video-grid');
let modalCloseTimer = 0;
let videoLoadTimer = 0;
let videoOrientationRequest = 0;
function normalizeGoogleDriveVideoUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return '';
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'drive.google.com' || url.username || url.password) return '';
  let id = '';
  const filePath = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,200})\/(?:view|preview)\/?$/u);
  if (filePath) id = filePath[1];
  else if (url.pathname === '/open') id = url.searchParams.get('id') || '';
  if (!/^[A-Za-z0-9_-]{10,200}$/u.test(id)) return '';
  const preview = new URL(`https://drive.google.com/file/d/${id}/preview`);
  const resourceKey = url.searchParams.get('resourcekey') || url.searchParams.get('resourceKey') || '';
  if (resourceKey && /^[A-Za-z0-9_-]{1,200}$/u.test(resourceKey)) preview.searchParams.set('resourcekey', resourceKey);
  return preview.toString();
}
function googleDriveViewUrl(previewUrl) {
  const match = previewUrl.match(/^https:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]{10,200})\/preview(?:\?resourcekey=([A-Za-z0-9_-]{1,200}))?$/u);
  if (!match) return '';
  const view = new URL(`https://drive.google.com/file/d/${match[1]}/view`);
  if (match[2]) view.searchParams.set('resourcekey', match[2]);
  return view.toString();
}
function googleDriveThumbnailUrl(previewUrl) {
  const match = previewUrl.match(/^https:\/\/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]{10,200})\/preview(?:\?resourcekey=([A-Za-z0-9_-]{1,200}))?$/u);
  if (!match) return '';
  const thumbnail = new URL('https://drive.google.com/thumbnail');
  thumbnail.searchParams.set('id', match[1]);
  thumbnail.searchParams.set('sz', 'w1000');
  if (match[2]) thumbnail.searchParams.set('resourcekey', match[2]);
  return thumbnail.toString();
}
function detectGoogleDriveOrientation(previewUrl) {
  const thumbnailUrl = googleDriveThumbnailUrl(previewUrl);
  if (!thumbnailUrl) return Promise.resolve('landscape');
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const finish = (orientation) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      resolve(orientation);
    };
    const timer = window.setTimeout(() => finish('landscape'), 1800);
    image.onload = () => finish(image.naturalHeight > image.naturalWidth * 1.12 ? 'portrait' : 'landscape');
    image.onerror = () => finish('landscape');
    image.src = thumbnailUrl;
  });
}
videoModalFrame.addEventListener('load', () => {
  if (!videoModalFrame.hasAttribute('src')) return;
  window.clearTimeout(videoLoadTimer);
  videoLoadTimer = 0;
  videoModalLoading.hidden = true;
});
function stopGoogleDrivePlayer() {
  videoOrientationRequest += 1;
  window.clearTimeout(videoLoadTimer);
  videoLoadTimer = 0;
  videoModalFrame.removeAttribute('src');
  videoModalFrame.hidden = true;
  videoModalLoading.hidden = true;
}
const closeVideoModal = () => {
  if (!videoModal.open || modalCloseTimer) return;
  videoModalPlayer.pause();
  stopGoogleDrivePlayer();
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
  videoModalPlayer.onloadedmetadata = null;
  videoModalPlayer.removeAttribute('src');
  videoModalPlayer.load();
  stopGoogleDrivePlayer();
  videoModalPlayer.hidden = true;
  videoModalPreview.hidden = false;
  videoModalExternal.hidden = true;
  videoModalExternal.removeAttribute('href');
  videoModal.dataset.videoOrientation = 'landscape';
  document.querySelectorAll('.video-card.is-active').forEach((card) => {
    card.classList.remove('is-active');
    card.setAttribute('aria-pressed', 'false');
  });
});
videoModal.addEventListener('click', (event) => {
  if (event.target === videoModal) closeVideoModal();
});

async function activateGalleryCard(card) {
  document.querySelectorAll('.video-card').forEach((otherCard) => {
    if (otherCard === card) return;
    otherCard.classList.remove('is-active');
    otherCard.setAttribute('aria-pressed', 'false');
  });
  card.setAttribute('aria-pressed', 'true');
  videoModalTitle.textContent = card.querySelector('h3').textContent;
  videoModalDescription.textContent = card.querySelector('p')?.textContent || '';
  const videoUrl = card.dataset.videoUrl || '';
  videoModalPlayer.pause();
  videoModalPlayer.onloadedmetadata = null;
  videoModalPlayer.removeAttribute('src');
  videoModalPlayer.load();
  stopGoogleDrivePlayer();
  videoModal.dataset.videoOrientation = 'landscape';
  const drivePreviewUrl = normalizeGoogleDriveVideoUrl(videoUrl);
  const configuredOrientation = card.dataset.videoOrientation || 'auto';
  const isDirectVideo = /\.(?:mp4|webm|ogg)(?:$|\?)/iu.test(videoUrl);
  const isDriveVideo = Boolean(drivePreviewUrl);
  videoModalPlayer.hidden = !isDirectVideo;
  videoModalPreview.hidden = isDirectVideo || isDriveVideo;
  videoModalFrame.hidden = true;
  videoModalExternal.hidden = !videoUrl || isDirectVideo;
  if (isDriveVideo) {
    videoModalExternal.href = googleDriveViewUrl(drivePreviewUrl);
    videoModalExternal.textContent = 'Buka di Google Drive';
    videoModalLoading.hidden = false;
    videoModalFrame.title = videoModalTitle.textContent;
  } else if (videoUrl && !isDirectVideo) {
    videoModalExternal.href = videoUrl;
    videoModalExternal.textContent = 'Buka video';
  }
  videoModal.classList.remove('is-closing');
  if (!videoModal.open) videoModal.showModal();
  if (isDirectVideo) {
    videoModalPlayer.onloadedmetadata = () => {
      videoModal.dataset.videoOrientation = configuredOrientation === 'auto'
        ? (videoModalPlayer.videoHeight > videoModalPlayer.videoWidth * 1.12 ? 'portrait' : 'landscape')
        : configuredOrientation;
    };
    if (configuredOrientation !== 'auto') videoModal.dataset.videoOrientation = configuredOrientation;
    videoModalPlayer.src = videoUrl;
  }
  if (isDriveVideo) {
    const requestId = ++videoOrientationRequest;
    videoModal.dataset.videoOrientation = configuredOrientation === 'auto' ? 'landscape' : configuredOrientation;
    const orientation = configuredOrientation !== 'auto' ? configuredOrientation : window.matchMedia('(max-width: 600px)').matches
      ? await detectGoogleDriveOrientation(drivePreviewUrl)
      : 'landscape';
    if (!videoModal.open || requestId !== videoOrientationRequest) return;
    videoModal.dataset.videoOrientation = orientation;
    videoModalFrame.hidden = false;
    videoModalFrame.src = drivePreviewUrl;
    videoLoadTimer = window.setTimeout(() => {
      videoLoadTimer = 0;
      videoModalLoading.hidden = true;
    }, 12_000);
  }
}
videoGrid.addEventListener('click', (event) => {
  const card = event.target.closest('.video-card');
  if (card) activateGalleryCard(card);
});
videoGrid.addEventListener('keydown', (event) => {
  const card = event.target.closest('.video-card');
  if (card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); activateGalleryCard(card); }
});
function prepareGalleryCard(card) {
  card.setAttribute('role', 'button');
  card.setAttribute('tabindex', '0');
  card.setAttribute('aria-pressed', 'false');
  card.setAttribute('aria-haspopup', 'dialog');
}
document.querySelectorAll('.video-card').forEach(prepareGalleryCard);

const guestNameTargets = [document.querySelector('#guest-name'), document.querySelector('#cover-guest-name')];
const rsvpNameInput = document.querySelector('#rsvp-name');
if (invitationType === 'name' && invitationCode) {
  const verifiedName = guestNameTargets[0]?.textContent?.trim() || '';
  if (verifiedName) {
    rsvpNameInput.value = verifiedName;
    rsvpNameInput.readOnly = true;
    rsvpNameInput.setAttribute('aria-readonly', 'true');
    rsvpNameInput.autocomplete = 'off';
  }
}
let resolvedGuest = Boolean(invitationCode);
const setGuestName = (name) => {
  guestNameTargets.forEach((target) => { target.textContent = name; });
  document.querySelector('#invitation-resolution-status').hidden = true;
  document.querySelector('#invitation-resolution-note').hidden = true;
  resolvedGuest = true;
  if (rsvpReady) rsvpSubmit.disabled = rsvpAlreadySubmitted || (personalRsvp && !rsvpAvailabilityReady);
};

async function resolveGuestFromToken(token) {
  const controller = new AbortController();
  const resolutionStatus = document.querySelector('#invitation-resolution-status');
  const resolutionNote = document.querySelector('#invitation-resolution-note');
  const timeout = window.setTimeout(() => {
    if (!resolvedGuest) {
      controller.abort();
      resolutionStatus.textContent = 'Nama penerima belum dapat diverifikasi. Periksa koneksi atau gunakan undangan umum.';
      resolutionStatus.hidden = false;
      resolutionNote.textContent = resolutionStatus.textContent;
      resolutionNote.hidden = false;
      openInvitationButton.disabled = false;
    }
  }, 4000);
  try {
    const response = await fetch('/api/invitations/resolve', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token })
    });
    if (!response.ok) throw new Error('Personal invitation lookup failed.');
    const result = await response.json();
    if (result?.expired === true) {
      window.location.replace('/undangan-telah-berakhir');
      return;
    }
    if (result?.valid !== true || typeof result.guest?.name !== 'string') throw new Error('Personal invitation is invalid.');
    const name = result.guest.name.trim();
    if (!name || Array.from(name).length > 80) throw new Error('Personal invitation name is invalid.');
    setGuestName(name);
    openInvitationButton.disabled = false;
    void loadRsvpAvailability();
  } catch {
    if (!resolvedGuest && !controller.signal.aborted) {
      resolutionStatus.textContent = 'Tautan personal tidak valid atau tidak dapat dimuat. Anda masih dapat membuka undangan umum.';
      resolutionStatus.hidden = false;
      resolutionNote.textContent = resolutionStatus.textContent;
      resolutionNote.hidden = false;
      openInvitationButton.disabled = false;
    }
  } finally {
    window.clearTimeout(timeout);
  }
}
if (invitationToken && !resolvedGuest) openInvitationButton.disabled = true;
if (!invitationToken && !invitationCode) {
  guestNameTargets.forEach((target) => { target.textContent = 'Tamu Undangan'; });
  resolvedGuest = true;
}
if (invitationToken) void resolveGuestFromToken(invitationToken);

// The confirmed event date remains usable while the committee finalizes the hour.
let eventDate = Date.parse('2026-12-30T00:00:00+08:00');
let serverClockOffset = 0;
let simulatedWitaTimestamp = null;
const localWitaSimulation = document.documentElement.dataset.developmentPreview === 'true'
  ? new URLSearchParams(window.location.search).get('simulateWita') : null;
const countdownDays = document.querySelector('#countdown-days');
const countdownHours = document.querySelector('#countdown-hours');
const countdownMinutes = document.querySelector('#countdown-minutes');
const countdownSeconds = document.querySelector('#countdown-seconds');
const countdownClock = document.querySelector('#countdown-clock');
const countdownDigitState = new WeakMap();
let countdownIsVisible = false;
if ('IntersectionObserver' in window) {
  const countdownVisibility = new IntersectionObserver(([entry]) => {
    countdownIsVisible = entry.isIntersecting;
  });
  countdownVisibility.observe(document.querySelector('.countdown-card'));
} else {
  countdownIsVisible = true;
}
function createCountdownDigit(value) {
  const digit = document.createElement('span');
  digit.className = 'digit';
  digit.setAttribute('aria-hidden', 'true');
  const idle = document.createElement('span');
  idle.className = 'digit-idle';
  idle.textContent = value;
  digit.append(idle);
  countdownDigitState.set(digit, { value, job: null });
  return digit;
}
function settleCountdownDigit(digit, value) {
  const state = countdownDigitState.get(digit);
  if (!state) return;
  if (state.job) {
    state.job.animations.forEach((animation) => animation.cancel());
    state.job = null;
  }
  digit.querySelectorAll('.flap').forEach((layer) => layer.remove());
  digit.querySelector('.digit-idle').textContent = value;
  digit.removeAttribute('aria-busy');
  state.value = value;
}
function makeCountdownFlap(position, value) {
  const layer = document.createElement('span');
  layer.className = `flap ${position}`;
  const glyph = document.createElement('span');
  glyph.className = 'glyph';
  glyph.textContent = value;
  layer.append(glyph);
  return layer;
}
function updateCountdownDigit(digit, next, animate) {
  const state = countdownDigitState.get(digit);
  if (state.value === next) return;
  const previous = state.value;
  settleCountdownDigit(digit, previous);
  if (!animate || motionPreference.matches || !countdownIsVisible || document.hidden || typeof digit.animate !== 'function') {
    settleCountdownDigit(digit, next);
    return;
  }
  const duration = 500;
  const oldTop = makeCountdownFlap('top', previous);
  const oldBottom = makeCountdownFlap('bottom', previous);
  const newTop = makeCountdownFlap('top', next);
  const newBottom = makeCountdownFlap('bottom', next);
  digit.append(oldTop, oldBottom, newTop, newBottom);
  digit.setAttribute('aria-busy', 'true');
  state.value = next;
  const options = { duration, fill: 'both', easing: 'linear' };
  const animations = [
    oldTop.animate([
      { transform: 'rotateX(0deg)', visibility: 'visible', offset: 0 },
      { transform: 'rotateX(-90deg)', visibility: 'visible', offset: .4999 },
      { transform: 'rotateX(-90deg)', visibility: 'hidden', offset: .5 },
      { transform: 'rotateX(-90deg)', visibility: 'hidden', offset: 1 }
    ], options),
    oldBottom.animate([{ visibility: 'visible', offset: 0 }, { visibility: 'visible', offset: .4999 }, { visibility: 'hidden', offset: .5 }, { visibility: 'hidden', offset: 1 }], options),
    newTop.animate([{ visibility: 'hidden', offset: 0 }, { visibility: 'hidden', offset: .4999 }, { visibility: 'visible', offset: .5 }, { visibility: 'visible', offset: 1 }], options),
    newBottom.animate([
      { transform: 'rotateX(90deg)', visibility: 'hidden', offset: 0 },
      { transform: 'rotateX(90deg)', visibility: 'hidden', offset: .4999 },
      { transform: 'rotateX(90deg)', visibility: 'visible', offset: .5 },
      { transform: 'rotateX(0deg)', visibility: 'visible', offset: 1 }
    ], options)
  ];
  const job = { animations };
  state.job = job;
  Promise.all(animations.map((animation) => animation.finished))
    .then(() => { if (state.job === job) settleCountdownDigit(digit, next); })
    .catch(() => { if (state.job === job) settleCountdownDigit(digit, next); });
}
function paintCountdownNumber(element, number, unit, animate = true) {
  const value = String(number).padStart(2, '0');
  if (element.children.length !== value.length || ![...element.children].every((digit) => countdownDigitState.has(digit))) {
    element.replaceChildren(...Array.from(value, createCountdownDigit));
  } else {
    [...value].forEach((digit, index) => updateCountdownDigit(element.children[index], digit, animate));
  }
  element.setAttribute('aria-label', `${value} ${unit}`);
}
const updateCountdown = () => {
  if (!Number.isFinite(eventDate)) return;
  const remainingSeconds = Math.max(0, Math.floor((eventDate - (simulatedWitaTimestamp ?? Date.now() + serverClockOffset)) / 1000));
  const days = Math.floor(remainingSeconds / 86_400);
  const hours = Math.floor((remainingSeconds % 86_400) / 3_600);
  const minutes = Math.floor((remainingSeconds % 3_600) / 60);
  const seconds = remainingSeconds % 60;
  paintCountdownNumber(countdownDays, days, 'hari');
  paintCountdownNumber(countdownHours, hours, 'jam');
  paintCountdownNumber(countdownMinutes, minutes, 'menit');
  paintCountdownNumber(countdownSeconds, seconds, 'detik');
  const clockText = `${String(hours).padStart(2, '0')} JAM · ${String(minutes).padStart(2, '0')} MENIT · ${String(seconds).padStart(2, '0')} DETIK`;
  if (countdownClock.textContent !== clockText) countdownClock.textContent = clockText;
};
updateCountdown();
window.setInterval(updateCountdown, 1000);
motionPreference.addEventListener?.('change', () => {
  if (motionPreference.matches) document.querySelectorAll('.digit').forEach((digit) => settleCountdownDigit(digit, countdownDigitState.get(digit)?.value));
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) document.querySelectorAll('.digit').forEach((digit) => settleCountdownDigit(digit, countdownDigitState.get(digit)?.value));
});

const locationDirections = document.querySelector('#location-directions');

const form = document.querySelector('#rsvp-form');
const attendance = document.querySelector('#attendance');
const guestCountInput = document.querySelector('#guest-count');
const guestCountHelp = document.querySelector('#guest-count-help');
const messageInput = document.querySelector('#rsvp-message');
const messageLabel = document.querySelector('#guestbook-message-label');
const messageCounter = document.querySelector('#message-counter');
const rsvpStatus = document.querySelector('#rsvp-status');
const rsvpSubmit = document.querySelector('#rsvp-submit');
const rsvpOneTimeState = document.querySelector('#rsvp-one-time-state');
const whatsappConfigNote = document.querySelector('#whatsapp-config-note');
const guestbookList = document.querySelector('#guestbook-list');
const guestbookTotal = document.querySelector('#guestbook-total');
const guestbookMore = document.querySelector('#guestbook-more');
const guestbookLoading = document.querySelector('#guestbook-loading');
let rsvpReady = false;
const personalRsvp = Boolean(invitationToken || invitationCode);
form.hidden = true;
let rsvpAvailabilityReady = false;
let rsvpAlreadySubmitted = false;
document.querySelector('#rsvp-one-time-note').hidden = !personalRsvp;
let maxAttendanceCount = 25;
let savedGuestCount = null;
function populateGuestCountOptions(preferredValue = '') {
  const isAttending = attendance.value === 'Hadir';
  const isNotAttending = attendance.value === 'Tidak Hadir';
  const options = [];
  if (isNotAttending) {
    const zero = document.createElement('option'); zero.value = '0'; zero.textContent = '0 — Tidak hadir'; zero.selected = true; options.push(zero);
  } else {
    const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = 'Pilih jumlah kehadiran'; options.push(placeholder);
    for (let count = 1; count <= maxAttendanceCount; count += 1) {
      const option = document.createElement('option'); option.value = String(count); option.textContent = `${count} orang`; options.push(option);
    }
  }
  guestCountInput.replaceChildren(...options);
  const preferred = String(preferredValue || '');
  if (isAttending && Number(preferred) >= 1 && Number(preferred) <= maxAttendanceCount) guestCountInput.value = preferred;
  else if (!isNotAttending) guestCountInput.value = '';
}
function syncGuestCount({ focus = false } = {}) {
  const isAttending = attendance.value === 'Hadir';
  const previousValue = isAttending ? (guestCountInput.value || savedGuestCount || '') : '0';
  guestCountInput.disabled = !isAttending;
  guestCountInput.required = isAttending;
  populateGuestCountOptions(previousValue);
  guestCountInput.setCustomValidity('');
  guestCountHelp.textContent = isAttending
    ? `Pilih jumlah orang yang akan hadir, maksimal ${maxAttendanceCount} orang.`
    : attendance.value === 'Tidak Hadir' ? 'Jumlah otomatis 0 saat memilih Tidak Hadir.' : 'Pilih status kehadiran terlebih dahulu.';
  if (focus && isAttending) guestCountInput.focus({ preventScroll: true });
}
attendance.addEventListener('change', () => syncGuestCount({ focus: attendance.value === 'Hadir' }));
syncGuestCount();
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
if (personalRsvp) {
  form.hidden = true;
  rsvpOneTimeState.hidden = false;
  rsvpOneTimeState.textContent = 'Memeriksa status konfirmasi undangan…';
} else {
  form.hidden = true;
  rsvpOneTimeState.hidden = false;
  const title = document.createElement('strong');
  title.textContent = 'Khusus Tamu Undangan';
  const copy = document.createElement('span');
  copy.textContent = 'Konfirmasi kehadiran hanya dapat diisi melalui tautan undangan personal yang Anda terima.';
  rsvpOneTimeState.replaceChildren(title, copy);
}
if (invitationCode) void loadRsvpAvailability();
let guestbookCursor = null;
let guestbookBusy = false;
let guestbookDone = false;
let guestbookSeen = new Set();
let guestbookStarted = false;

whatsappConfigNote.hidden = true;

messageInput.addEventListener('input', () => {
  messageCounter.textContent = `${Array.from(messageInput.value).length} / ${messageInput.maxLength} karakter`;
});

async function loadMyRsvp() {
  if ((!invitationToken && !invitationCode) || !resolvedGuest) return;
  try {
    const url = new URL('/api/rsvp/me', location.origin);
    if (invitationCode) url.searchParams.set('code', invitationCode);
    const response = await fetch(url, { headers: { ...(invitationToken ? { Authorization: `Bearer ${invitationToken}` } : {}), 'X-RSVP-Submission-Id': submissionId }, cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!response.ok) return;
    const state = await response.json();
    attendance.value = state.attendance === 'attending' ? 'Hadir' : state.attendance === 'not_attending' ? 'Tidak Hadir' : '';
    savedGuestCount = state.attendance === 'attending' ? Number(state.guestCount || 1) : 0;
    syncGuestCount();
  } catch { /* The invitation remains readable while RSVP is unavailable. */ }
}

function showRsvpUsedState() {
  rsvpAlreadySubmitted = true;
  rsvpAvailabilityReady = true;
  form.hidden = true;
  rsvpOneTimeState.hidden = false;
  const icon = document.createElement('span'); icon.className = 'rsvp-one-time-check'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = '✓';
  const title = document.createElement('strong'); title.textContent = 'Konfirmasi Telah Tercatat';
  const copy = document.createElement('span'); copy.textContent = 'Terima kasih atas konfirmasi kehadiran Anda. Undangan ini telah digunakan untuk mengisi RSVP.';
  const contact = document.createElement('span'); contact.textContent = 'Apabila terdapat perubahan konfirmasi, silakan menghubungi panitia.';
  rsvpOneTimeState.replaceChildren(icon, title, copy, contact);
}

async function loadRsvpAvailability() {
  if (!personalRsvp) return;
  form.hidden = true;
  rsvpAvailabilityReady = false;
  rsvpOneTimeState.hidden = false;
  rsvpOneTimeState.textContent = 'Memeriksa status konfirmasi undangan…';
  try {
    const url = new URL('/api/rsvp/status', location.origin);
    if (invitationCode) url.searchParams.set('code', invitationCode);
    const response = await fetch(url, { headers: { ...(invitationToken ? { Authorization: `Bearer ${invitationToken}` } : {}) }, cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error('Status RSVP belum dapat diperiksa.');
    const state = await response.json();
    rsvpAvailabilityReady = true;
    if (state.available !== true) { showRsvpUsedState(); return; }
    rsvpAlreadySubmitted = false;
    rsvpOneTimeState.hidden = true;
    form.hidden = false;
    rsvpSubmit.disabled = !rsvpReady;
  } catch {
    rsvpOneTimeState.replaceChildren();
    const message = document.createElement('span'); message.textContent = 'Status RSVP belum dapat diperiksa. Formulir tetap terkunci sampai koneksi berhasil.';
    const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'button button-outline'; retry.textContent = 'Coba lagi';
    retry.addEventListener('click', () => { void loadRsvpAvailability(); });
    rsvpOneTimeState.append(message, retry);
  }
}

async function loadGuestbookConfig() {
  try {
    const response = await fetch('/api/guestbook/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('unavailable');
    const config = await response.json();
    rsvpReady = true;
    maxAttendanceCount = Math.min(100, Math.max(1, Number(config.maxAttendanceCount) || 25));
    syncGuestCount();
    messageInput.maxLength = Math.min(500, Number(config.maxMessageLength) || 500);
    messageLabel.hidden = !config.guestbookEnabled;
    messageCounter.hidden = !config.guestbookEnabled;
    messageInput.disabled = !config.guestbookEnabled;
    messageCounter.textContent = `0 / ${messageInput.maxLength} karakter`;
    rsvpSubmit.disabled = !personalRsvp || rsvpAlreadySubmitted || !rsvpAvailabilityReady;
    setRsvpStatus('');
    if (!config.guestbookEnabled && messageInput.value) setRsvpStatus('Pengiriman ucapan sedang dinonaktifkan. Teks ucapan Anda tidak akan dikirim; RSVP tetap tersedia.', 'loading');
  } catch {
    rsvpReady = false;
    rsvpSubmit.disabled = true;
    setRsvpStatus('Konfirmasi belum dapat disimpan. Silakan coba lagi nanti atau hubungi panitia.', 'error');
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

function setRsvpStatus(message, state = '') {
  rsvpStatus.className = state ? `is-${state}` : '';
  rsvpStatus.textContent = message;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!personalRsvp || !rsvpReady || !rsvpAvailabilityReady || rsvpAlreadySubmitted) {
    setRsvpStatus('Konfirmasi belum dapat disimpan. Silakan coba lagi nanti.', 'error');
    return;
  }
  if (!form.reportValidity()) return;
  rsvpSubmit.disabled = true;
  setRsvpStatus('Menyimpan konfirmasi…', 'loading');
  try {
    const response = await fetch('/api/rsvp', {
      method: 'POST', cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(invitationToken ? { token: invitationToken } : {}), ...(invitationCode ? { invitationCode } : {}), name: rsvpNameInput.value,
        submissionId, attendance: attendance.value === 'Hadir' ? 'attending' : 'not_attending',
        guestCount: attendance.value === 'Hadir' ? Number(guestCountInput.value) : 0,
        message: messageInput.disabled ? '' : messageInput.value,
        idempotencyKey })
    });
    const result = await response.json();
    if (!response.ok || !result.saved) {
      if (response.status === 409 && result.code === 'RSVP_ALREADY_SUBMITTED') { showRsvpUsedState(); return; }
      setRsvpStatus(result.error || 'Konfirmasi belum tersimpan. Silakan coba lagi.', 'error');
      return;
    }
    idempotencyKey = createClientUuid();
    messageInput.value = '';
    messageInput.dispatchEvent(new Event('input'));
    if (personalRsvp) showRsvpUsedState();
    else setRsvpStatus(result.publication === 'published'
      ? 'Terima kasih! Konfirmasi kehadiran Anda telah tersimpan dan ucapan Anda telah ditampilkan.'
      : result.publication === 'pending'
        ? 'Terima kasih! Konfirmasi kehadiran Anda telah tersimpan. Ucapan Anda akan ditampilkan setelah mendapat persetujuan panitia.'
        : 'Terima kasih! Konfirmasi kehadiran Anda telah berhasil disimpan.', 'success');
    if (result.publication === 'published') void loadGuestbook(true);
  } catch {
    setRsvpStatus('Konfirmasi belum tersimpan. Silakan coba lagi atau hubungi panitia.', 'error');
  } finally {
    rsvpSubmit.disabled = !personalRsvp || rsvpAlreadySubmitted || !rsvpReady || !rsvpAvailabilityReady;
  }
});

const eventSection = document.querySelector('#informasi');
const rundownSection = document.querySelector('#rundown');
const locationSection = document.querySelector('#lokasi');
const gallerySection = document.querySelector('#galeri');
const rundownTimeline = document.querySelector('#rundown-timeline');
const rundownDescription = document.querySelector('#rundown-description');
let publishedWebsiteContent = null;
let publishedWebsiteContentSignature = '';
let publishedRundownRenderSignature = '';
let rundownTimer = 0;
const approvedAgendaNames = [
  'Registrasi barcode, coffee break, dan pembukaan pameran',
  'Pembukaan, doa lintas agama, Indonesia Raya, dan Mars ApotekKU',
  'Video Laporan Kebaikan berdasarkan Tri Hita Karana',
  'Sambutan Ketua Panitia, perwakilan pemerintah, dan perwakilan prinsipal',
  'Arahan visi ApotekKU oleh Direktur Utama menuju 200 outlet pada 2030',
  'Deklarasi GPP Bintang 5 untuk 100 outlet',
  'Penyerahan simbolis program kepada perwakilan penerima',
  'Potong tumpeng',
  'Hiburan InsanKU dan ramah tamah',
  'Makan siang dan kunjungan pameran',
  'Penampilan guest star KIS Band',
  'Pengumuman undian member',
  'Foto bersama dan penutupan'
];
function renderApprovedAgendaFallback() {
  const fragment = document.createDocumentFragment();
  for (const title of approvedAgendaNames) {
    const row = document.createElement('article'); row.className = 'timeline-item';
    const time = document.createElement('span'); time.className = 'timeline-time';
    time.textContent = '—'; time.setAttribute('aria-label', 'Jam belum dipublikasikan');
    const point = document.createElement('span'); point.className = 'timeline-point'; point.setAttribute('aria-hidden', 'true'); point.textContent = '◆';
    const body = document.createElement('div'); body.className = 'timeline-card';
    const heading = document.createElement('h3'); heading.textContent = title;
    body.append(heading); row.append(time, point, body); fragment.append(row);
  }
  rundownTimeline.replaceChildren(fragment);
  rundownDescription.textContent = '';
}
renderApprovedAgendaFallback();
updateCountdown();

function safePublicUrl(value, hosts) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && hosts.includes(url.hostname.toLowerCase()) ? url.toString() : '';
  } catch { return ''; }
}

function renderRundown(content) {
  const agenda = Array.isArray(content.rundown) ? content.rundown.filter((item) => item.visible) : [];
  if (!agenda.length) return;
  rundownTimeline.replaceChildren();
  const cards = document.createDocumentFragment();
  for (const item of agenda) {
    const row = document.createElement('article');
    row.className = 'timeline-item';
    row.dataset.agendaId = item.id;
    const time = document.createElement('time');
    time.className = 'timeline-time';
    time.dateTime = item.start;
    time.textContent = `${item.start.replace(':', '.')}–${item.end.replace(':', '.')}`;
    const point = document.createElement('span');
    point.className = 'timeline-point';
    point.setAttribute('aria-hidden', 'true');
    point.textContent = '◇';
    const body = document.createElement('div');
    body.className = 'timeline-card';
    const title = document.createElement('h3');
    title.textContent = item.title;
    const description = document.createElement('p');
    description.textContent = item.description;
    description.hidden = !item.description;
    body.append(title, description);
    row.append(time, point, body);
    cards.append(row);
  }
  rundownTimeline.append(cards);
  registerRevealItems([...rundownTimeline.querySelectorAll('.timeline-item')]);
  rundownDescription.textContent = content.event.startTime ? `Acara dimulai pukul ${content.event.startTime} WITA.` : '';
  // Keep the approved section shell visible when no published agenda exists.
  // Only agenda rows are empty; the section itself is never removed by a
  // transient API failure.
  rundownSection.hidden = false;
  updateRundownState();
}

function updateRundownState() {
  if (!publishedWebsiteContent) return;
  const { rundown, rundownOverride, event } = publishedWebsiteContent;
  const states = window.resolveRundownStates(rundown, rundownOverride, event.date, simulatedWitaTimestamp ?? Date.now() + serverClockOffset);
  for (const row of rundownTimeline.querySelectorAll('.timeline-item')) {
    const state = states.get(row.dataset.agendaId) || 'upcoming';
    row.dataset.state = state;
    row.classList.toggle('is-live', state === 'live');
    row.classList.toggle('is-completed', state === 'completed');
    const point = row.querySelector('.timeline-point');
    if (point) point.textContent = state === 'upcoming' ? '◇' : '◆';
  }
}

function installRundownDevelopmentSimulator() {
  if (document.documentElement.dataset.developmentPreview !== 'true') return;
  let playing = false;
  let speed = 1;
  let timer = 0;
  let realAnchor = 0;
  let eventAnchor = 0;
  let playButton;
  const panel = document.createElement('details');
  panel.id = 'rundown-dev-simulator';
  panel.open = true;
  const heading = document.createElement('summary'); heading.textContent = 'Simulasi rundown (development)';
  const label = document.createElement('label'); label.htmlFor = 'rundown-dev-time'; label.textContent = 'Waktu simulasi WITA';
  const input = document.createElement('input'); input.id = 'rundown-dev-time'; input.type = 'datetime-local'; input.step = '60';
  const controls = document.createElement('div'); controls.className = 'rundown-dev-controls';
  const transport = document.createElement('div'); transport.className = 'rundown-dev-transport';
  playButton = document.createElement('button'); playButton.type = 'button'; playButton.textContent = 'Play';
  const speedLabel = document.createElement('label'); speedLabel.htmlFor = 'rundown-dev-speed'; speedLabel.textContent = 'Kecepatan';
  const speedSelect = document.createElement('select'); speedSelect.id = 'rundown-dev-speed';
  for (const value of [1, 10, 60]) speedSelect.add(new Option(`${value}x`, String(value)));
  const previous = document.createElement('button'); previous.type = 'button'; previous.textContent = 'Agenda sebelumnya';
  const next = document.createElement('button'); next.type = 'button'; next.textContent = 'Agenda berikutnya';
  const repeat = document.createElement('button'); repeat.type = 'button'; repeat.textContent = 'Ulangi simulasi';
  const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = 'Gunakan waktu server';
  const getWitaInputValue = (timestamp) => {
    const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(timestamp);
    return parts.replace(' ', 'T');
  };
  const currentSimulationTime = () => playing
    ? eventAnchor + (Date.now() - realAnchor) * speed
    : simulatedWitaTimestamp ?? Date.now() + serverClockOffset;
  const setSimulationTime = (timestamp, syncInput = true) => {
    simulatedWitaTimestamp = timestamp;
    if (playing) { eventAnchor = timestamp; realAnchor = Date.now(); }
    if (syncInput) input.value = getWitaInputValue(timestamp);
    updateCountdown();
    updateRundownState();
  };
  const pause = () => {
    if (playing) setSimulationTime(currentSimulationTime());
    playing = false;
    if (timer) window.clearInterval(timer);
    timer = 0;
    playButton.textContent = 'Play';
    playButton.setAttribute('aria-pressed', 'false');
  };
  const tick = () => setSimulationTime(currentSimulationTime());
  const play = () => {
    if (playing) { pause(); return; }
    eventAnchor = currentSimulationTime();
    realAnchor = Date.now();
    playing = true;
    playButton.textContent = 'Pause';
    playButton.setAttribute('aria-pressed', 'true');
    timer = window.setInterval(tick, 250);
  };
  const agendaTimes = () => (publishedWebsiteContent?.rundown || [])
    .filter((item) => item.visible !== false)
    .slice().sort((a, b) => a.start.localeCompare(b.start))
    .map((item) => ({ item, start: Date.parse(`${publishedWebsiteContent.event.date}T${item.start}:00+08:00`), end: Date.parse(`${publishedWebsiteContent.event.date}T${item.end}:00+08:00`) }));
  const stepAgenda = (direction) => {
    const agenda = agendaTimes();
    if (!agenda.length) return;
    const now = currentSimulationTime();
    const states = window.resolveRundownStates(publishedWebsiteContent.rundown, publishedWebsiteContent.rundownOverride, publishedWebsiteContent.event.date, now);
    let index = agenda.findIndex(({ item }) => states.get(item.id) === 'live');
    if (index < 0) index = direction > 0
      ? agenda.findIndex(({ start }) => start > now)
      : agenda.findLastIndex(({ end }) => end <= now);
    else index += direction;
    if (index < 0 || index >= agenda.length) return;
    setSimulationTime(agenda[index].start + 1_000);
  };
  input.value = localWitaSimulation?.slice(0, 16) || getWitaInputValue(Date.now() + serverClockOffset);
  const applySimulation = () => {
    const timestamp = Date.parse(`${input.value}:00+08:00`);
    if (!Number.isFinite(timestamp)) return;
    setSimulationTime(timestamp);
  };
  input.addEventListener('change', applySimulation);
  playButton.addEventListener('click', play);
  speedSelect.addEventListener('change', () => {
    const now = currentSimulationTime();
    speed = Number(speedSelect.value) || 1;
    if (playing) { eventAnchor = now; realAnchor = Date.now(); }
  });
  previous.addEventListener('click', () => stepAgenda(-1));
  next.addEventListener('click', () => stepAgenda(1));
  repeat.addEventListener('click', () => {
    pause();
    const first = agendaTimes()[0];
    if (!first) return;
    setSimulationTime(first.start - 60_000);
    play();
  });
  reset.addEventListener('click', () => {
    pause();
    simulatedWitaTimestamp = null;
    input.value = getWitaInputValue(Date.now() + serverClockOffset);
    updateCountdown();
    updateRundownState();
  });
  transport.append(playButton, speedLabel, speedSelect);
  controls.append(previous, next, repeat, reset);
  panel.append(heading, label, input, transport, controls);
  document.body.append(panel);
  if (localWitaSimulation) applySimulation();
}

installRundownDevelopmentSimulator();

function applyWebsiteContent(content) {
  if (!content || typeof content !== 'object') return;
  publishedWebsiteContent = content;
  const { event, cover, location, contact, gallery, footer } = content;
  const safeName = event.name || '';
  document.querySelector('#event-title').textContent = safeName;
  document.querySelector('#event-description').textContent = event.description || event.theme || '';
  document.querySelector('#event-tagline').textContent = event.tagline || '';
  eventSection.hidden = event.visible !== true;
  const details = eventSection.querySelectorAll('.event-detail');
  const dateLabel = document.querySelector('#event-date');
  dateLabel.textContent = event.date ? new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone: 'Asia/Makassar' }).format(new Date(`${event.date}T00:00:00+08:00`)) : '';
  if (details[0]) details[0].hidden = !event.date;
  const timeDetail = document.querySelector('#event-time-detail');
  const timeText = [event.registrationTime && `Registrasi ${event.registrationTime}`, event.startTime && `Mulai ${event.startTime}`, event.endTime && `Selesai ${event.endTime}`].filter(Boolean).join(' · ');
  document.querySelector('#event-time').textContent = timeText;
  document.querySelector('#event-time-caption').textContent = timeText ? 'WITA' : '';
  timeDetail.hidden = !timeText;
  if (details[2]) { document.querySelector('#event-venue').textContent = location.venue || ''; document.querySelector('#event-address').textContent = location.address || ''; details[2].hidden = !location.venue; }
  const target = event.countdownTarget || (event.date ? `${event.date}T${event.startTime || '00:00'}:00+08:00` : '');
  eventDate = target ? Date.parse(target) : NaN;
  document.querySelector('.countdown-card').hidden = !Number.isFinite(eventDate);
  updateCountdown();

  // The INFINITY 8 artwork is permanent; CMS controls the additional brand logo.
  const secondaryLogo = document.querySelector('#cover-apotekku-logo');
  secondaryLogo.hidden = cover.logoVisible === false || !cover.logo;
  if (cover.logo) secondaryLogo.src = `/${cover.logo.startsWith('assets/brand/') ? 'assets/logo/logo.png' : cover.logo}`;
  document.querySelector('.cover-theme').textContent = cover.theme || '';
  document.querySelector('.cover-tagline').textContent = cover.tagline || '';

  const rundownRenderSignature = JSON.stringify({ eventDate: event.date, startTime: event.startTime, rundown: content.rundown });
  if (rundownRenderSignature !== publishedRundownRenderSignature) {
    publishedRundownRenderSignature = rundownRenderSignature;
    renderRundown(content);
  } else {
    updateRundownState();
  }
  if (rundownTimer) window.clearInterval(rundownTimer);
  rundownTimer = window.setInterval(updateRundownState, 1_000);

  const locationIsActive = location.active === true && Boolean(location.venue);
  locationSection.hidden = !locationIsActive;
  document.querySelector('#location-title').textContent = location.venue ? 'Lokasi Acara' : '';
  document.querySelector('.location-section .section-heading p').textContent = location.venue || '';
  document.querySelector('#location-venue').textContent = location.venue || '';
  document.querySelector('#location-address').textContent = location.address || '';
  const map = document.querySelector('#location-map');
  const embedUrl = safePublicUrl(location.mapsEmbedUrl, ['www.google.com']);
  map.src = embedUrl;
  map.parentElement.hidden = !embedUrl;
  const directionsUrl = safePublicUrl(location.mapsUrl, ['maps.google.com', 'www.google.com', 'google.com']);
  locationDirections.href = directionsUrl;
  locationDirections.hidden = !directionsUrl || !locationIsActive;

  const galleryItems = gallery.filter((item) => item.visible);
  if (galleryItems.length) videoGrid.replaceChildren();
  for (const [index, item] of galleryItems.entries()) {
    const card = document.createElement('article');
    card.className = 'video-card';
    card.dataset.videoUrl = normalizeGoogleDriveVideoUrl(item.videoUrl) || safePublicUrl(item.videoUrl, ['www.youtube.com', 'youtube.com', 'youtu.be', 'player.vimeo.com', 'vimeo.com', 'infinity8.apotekku.com']);
    card.dataset.videoOrientation = ['portrait', 'landscape'].includes(item.orientation) ? item.orientation : 'auto';
    const thumb = document.createElement('div'); thumb.className = 'video-thumb';
    if (item.thumbnail || item.imageUrl) { const img = document.createElement('img'); img.src = safePublicUrl(item.thumbnail || item.imageUrl, ['infinity8.apotekku.com']); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; thumb.append(img); }
    const play = document.createElement('span'); play.className = 'play-button'; play.setAttribute('aria-hidden', 'true'); play.textContent = '▶'; thumb.append(play);
    const number = document.createElement('span'); number.className = 'video-number'; number.textContent = `VIDEO ${String(index + 1).padStart(2, '0')}`;
    const title = document.createElement('h3'); title.textContent = item.title;
    const description = document.createElement('p'); description.textContent = item.description;
    card.append(thumb, number, title, description);
    if (item.videoUrl || item.imageUrl) prepareGalleryCard(card);
    videoGrid.append(card);
  }
  registerRevealItems([...videoGrid.querySelectorAll('.video-card')]);
  gallerySection.hidden = gallery.length > 0 && galleryItems.length === 0;
  document.querySelector('#gallery-title').textContent = 'Galeri';
  document.querySelector('#gallery-description').textContent = galleryItems.length ? '' : '';

  whatsappConfigNote.replaceChildren();
  const number = contact.active ? String(contact.whatsapp || '') : '';
  if (/^\d{8,15}$/u.test(number)) {
    const link = document.createElement('a');
    link.href = `https://wa.me/${number}${contact.message ? `?text=${encodeURIComponent(contact.message)}` : ''}`;
    link.textContent = contact.name ? `Hubungi ${contact.name} melalui WhatsApp` : 'Hubungi panitia melalui WhatsApp';
    link.target = '_blank'; link.rel = 'noopener noreferrer'; whatsappConfigNote.append(link); whatsappConfigNote.hidden = false;
  }
  const footerContact = document.querySelector('#footer-contact');
  footerContact.textContent = footer.contact || '';
  footerContact.hidden = !footer.contact;
  const footerSocials = document.querySelector('#footer-socials');
  footerSocials.replaceChildren();
  const socialLinks = [['Instagram', footer.instagram], ['Website', footer.website], ...(footer.links || []).map((item) => [item.label, item.url])];
  for (const [label, value] of socialLinks) {
    const url = safePublicUrl(value, ['infinity8.apotekku.com', 'www.instagram.com', 'instagram.com', 'www.facebook.com', 'facebook.com', 'www.youtube.com', 'youtube.com']);
    if (!url) continue;
    const link = document.createElement('a'); link.href = url; link.textContent = label; link.target = '_blank'; link.rel = 'noopener noreferrer'; footerSocials.append(link);
  }
  footerSocials.hidden = footerSocials.childElementCount === 0;
}

async function loadWebsiteContent() {
  try {
    const response = await fetch('/api/website-content', { cache: 'no-store' });
    if (!response.ok) return;
    const payload = await response.json();
    if (!payload.published || !payload.content) return;
    const candidate = payload.content;
    const serverTime = Date.parse(payload.serverNow);
    if (Number.isFinite(serverTime)) serverClockOffset = serverTime - Date.now();
    if (localWitaSimulation && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/u.test(localWitaSimulation)) {
      const simulated = Date.parse(`${localWitaSimulation.length === 16 ? `${localWitaSimulation}:00` : localWitaSimulation}+08:00`);
      if (Number.isFinite(simulated)) simulatedWitaTimestamp = simulated;
    }
    const signature = JSON.stringify(candidate);
    if (signature === publishedWebsiteContentSignature) return;
    publishedWebsiteContentSignature = signature;
    applyWebsiteContent(candidate);
  } catch {
    // The HTML contains the last approved fallback content. Keep it visible
    // when CMS/API is unavailable; unpublished CMS fields are never rendered
    // by this path.
  }
}
void loadWebsiteContent();
window.setInterval(() => {
  if (document.visibilityState === 'visible') void loadWebsiteContent();
}, 15_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void loadWebsiteContent(); });
