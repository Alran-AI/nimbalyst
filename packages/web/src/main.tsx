import './base.css';
import '@alran/collab-bundle/styles.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { initializeTheme } from './theme';
import { App } from './app/App';

initializeTheme();
createRoot(document.getElementById('root')!).render(<App />);
