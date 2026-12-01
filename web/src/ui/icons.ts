/** 도구 바·버튼용 선 아이콘 (20×20, currentColor) */
const svg = (body: string) =>
  `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  pen: svg('<path d="M4 16l.8-3.2L13.5 4a1.4 1.4 0 012 0l.5.5a1.4 1.4 0 010 2L7.2 15.2z"/><path d="M12 5.5l2.5 2.5"/>'),
  eraser: svg('<path d="M9 16h7"/><path d="M4.4 11.6l6.8-6.8a1.5 1.5 0 012.1 0l2.9 2.9a1.5 1.5 0 010 2.1L10 16H7.2l-2.8-2.8a1.1 1.1 0 010-1.6z"/><path d="M8 8l4 4"/>'),
  fill: svg('<path d="M3.8 9.2L9 4l6 6-5.2 5.2a1.4 1.4 0 01-2 0L3.8 11.2a1.4 1.4 0 010-2z"/><path d="M3.6 10.2h11.6"/><path d="M16.5 12.5s1.5 1.8 1.5 2.9a1.5 1.5 0 01-3 0c0-1.1 1.5-2.9 1.5-2.9z"/><path d="M7 2.5L9 4"/>'),
  eyedropper: svg('<path d="M13.6 3.2a1.9 1.9 0 012.7 2.7L14.5 7.7 11.8 5z"/><path d="M11 6.6l2.4 2.4"/><path d="M12 8L5.2 14.8 4 17l2.2-1.2L13 9"/>'),
  select: svg('<path d="M4 6V4h2M9 4h2M14 4h2v2M16 9v2M16 14v2h-2M11 16H9M6 16H4v-2M4 11V9"/>'),
  move: svg('<path d="M10 3v14M3 10h14"/><path d="M8 5l2-2 2 2M8 15l2 2 2-2M5 8l-2 2 2 2M15 8l2 2-2 2"/>'),
  aiArea: svg('<path d="M4 16c2 0 3-.8 3.2-2.6L13 7.6l1.8 1.8L9 15.2c-1.6.2-2.6 1-2.6 2.8"/><path d="M14.5 2.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"/>'),
  undo: svg('<path d="M7 4L3.5 7.5 7 11"/><path d="M3.5 7.5h8a4.5 4.5 0 010 9H9"/>'),
  redo: svg('<path d="M13 4l3.5 3.5L13 11"/><path d="M16.5 7.5h-8a4.5 4.5 0 000 9H11"/>'),
  minus: svg('<path d="M5 10h10"/>'),
  plus: svg('<path d="M5 10h10M10 5v10"/>'),
  arrowLeft: svg('<path d="M16 10H4M9 5l-5 5 5 5"/>'),
  arrowRight: svg('<path d="M4 10h12M11 5l5 5-5 5"/>'),
  copy: svg('<rect x="7" y="7" width="9" height="9" rx="1.5"/><path d="M13 7V5.5A1.5 1.5 0 0011.5 4h-6A1.5 1.5 0 004 5.5v6A1.5 1.5 0 005.5 13H7"/>'),
  play: svg('<path d="M6 4.5v11l9-5.5z" fill="currentColor"/>'),
  stop: svg('<rect x="5" y="5" width="10" height="10" rx="1" fill="currentColor"/>'),
  arrowUp: svg('<path d="M10 16V4M5 9l5-5 5 5"/>'),
  arrowDown: svg('<path d="M10 4v12M5 11l5 5 5-5"/>'),
  trash: svg('<path d="M4 6h12M8 6V4h4v2M6 6l.8 10h6.4L14 6"/>'),
  eye: svg('<path d="M2.5 10S5.2 5 10 5s7.5 5 7.5 5-2.7 5-7.5 5-7.5-5-7.5-5z"/><circle cx="10" cy="10" r="2.2"/>'),
  eyeOff: svg('<path d="M4 4l12 12"/><path d="M8.2 5.3A7.6 7.6 0 0110 5c4.8 0 7.5 5 7.5 5a12.6 12.6 0 01-2 2.6M12.6 14.4A6.6 6.6 0 0110 15c-4.8 0-7.5-5-7.5-5a12.7 12.7 0 013.1-3.6"/>'),
} as const;
