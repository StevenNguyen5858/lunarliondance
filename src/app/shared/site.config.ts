export const SITE = {
  name: 'Lunar Lion Dance',
  email: 'lunarlionofficial@gmail.com',
  instagram: 'https://www.instagram.com/lunarliondance/',
  facebook: 'https://www.facebook.com/p/Lunar-Lion-Dance-100090115921222/'
} as const;

export const PUBLIC_LINKS = [
  { path: '/', label: 'Home', exact: true },
  { path: '/book', label: 'Book', exact: false },
  { path: '/events', label: 'Events', exact: false },
  { path: '/join', label: 'Join', exact: false },
  { path: '/media', label: 'Share Media', exact: false },
  { path: '/contact', label: 'Contact', exact: false },
  { path: '/members', label: 'Members', exact: false }
];
