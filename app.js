const WHATSAPP_ADMIN_NUMBER = '';

const menuButton = document.querySelector('.menu-toggle');
const navigation = document.querySelector('#site-nav');

menuButton.addEventListener('click', () => {
  const isOpen = menuButton.getAttribute('aria-expanded') === 'true';
  menuButton.setAttribute('aria-expanded', String(!isOpen));
  menuButton.setAttribute('aria-label', isOpen ? 'Buka navigasi' : 'Tutup navigasi');
  navigation.classList.toggle('open', !isOpen);
});

navigation.addEventListener('click', (event) => {
  if (event.target.closest('a')) {
    navigation.classList.remove('open');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-label', 'Buka navigasi');
  }
});

const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const revealItems = [
  ...document.querySelectorAll('.site-header .brand, .cover-copy > *, .cover-art, .section-heading, .invitation-card, .event-card, .event-detail, .countdown-card, .video-card, .charity-copy, .timeline-item, .building-placeholder, .location-card, #rsvp .rsvp-wrap, .site-footer .brand-footer, .site-footer .footer-message, .site-footer .footer-meta, .site-footer small')
];

revealItems.forEach((item) => {
  item.classList.add('reveal');
  if (item.matches('.cover-copy > *')) item.classList.add('reveal-up');
  const siblingIndex = [...item.parentElement.children].indexOf(item);
  item.style.setProperty('--reveal-delay', `${Math.min(siblingIndex * 75, 375)}ms`);
});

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
const closeVideoModal = () => {
  if (videoModal.open) videoModal.close();
};
document.querySelector('#video-modal-close').addEventListener('click', closeVideoModal);
videoModal.addEventListener('click', (event) => {
  if (event.target === videoModal) closeVideoModal();
});

document.querySelectorAll('.video-card').forEach((card) => {
  const activate = () => {
    const selected = card.classList.toggle('is-active');
    card.setAttribute('aria-pressed', String(selected));
    videoModalTitle.textContent = card.querySelector('h3').textContent;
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

const guestName = (() => {
  const rawName = new URLSearchParams(window.location.search).get('tamu');
  const cleanedName = (rawName || '').trim();
  return Array.from(cleanedName).slice(0, 80).join('') || 'Tamu Undangan';
})();
document.querySelector('#guest-name').textContent = guestName;
document.querySelector('#rsvp-name').value = guestName;

const eventDate = Date.UTC(2026, 11, 30);
const today = new Date();
const todayDate = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
const daysUntilEvent = Math.max(0, Math.ceil((eventDate - todayDate) / 86_400_000));
document.querySelector('#countdown-days').textContent = String(daysUntilEvent).padStart(2, '0');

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
  document.querySelector('#cover').scrollIntoView({ behavior: motionPreference.matches ? 'auto' : 'smooth' });
});
