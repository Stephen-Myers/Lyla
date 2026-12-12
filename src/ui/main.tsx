import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Overlay } from './Overlay';
import './styles.css';

const syncHidden = () => document.documentElement.classList.toggle('page-hidden', document.hidden);
document.addEventListener('visibilitychange', syncHidden);
syncHidden();

// The overlay window loads this same page with #overlay.
const isOverlay = location.hash === '#overlay';
document.documentElement.classList.toggle('overlay', isOverlay);

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isOverlay ? <Overlay /> : <App />}</StrictMode>,
);
