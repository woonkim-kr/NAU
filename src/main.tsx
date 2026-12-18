import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatPage } from './client/ChatPage.tsx';
import './tokens.css';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing app root');
createRoot(root).render(<StrictMode><ChatPage /></StrictMode>);
