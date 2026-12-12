import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Overlay } from './Overlay';
// Fonts ship with the app instead of loading from Google.
import '@fontsource/orbitron/400.css';
import '@fontsource/orbitron/500.css';
import '@fontsource/orbitron/600.css';
import '@fontsource/orbitron/700.css';
import '@fontsource/sora/300.css';
import '@fontsource/sora/400.css';
import '@fontsource/sora/500.css';
import '@fontsource/sora/600.css';
import './styles.css';

const syncHidden = () => document.documentElement.classList.toggle('page-hidden', document.hidden);
document.addEventListener('visibilitychange', syncHidden);
syncHidden();

// The overlay window loads this same page with #overlay.
const isOverlay = location.hash === '#overlay';
document.documentElement.classList.toggle('overlay', isOverlay);
if (isOverlay) document.title = 'LYLA overlay';

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isOverlay ? <Overlay /> : <App />}</StrictMode>,
);
