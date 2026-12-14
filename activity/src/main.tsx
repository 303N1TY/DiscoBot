import { render } from 'preact';
import { App } from './app';
import { startMock } from './mock';
import { start } from './net';
import '@fontsource/doto/latin-800.css';
import '@fontsource/doto/latin-500.css';
import '@fontsource/inter-tight/latin-400.css';
import '@fontsource/inter-tight/latin-600.css';
import '@fontsource/inter-tight/latin-800.css';
import '@fontsource/space-mono/latin-400.css';
import '@fontsource/space-mono/latin-700.css';
import './style.css';

if (new URLSearchParams(location.search).has('mock')) startMock();
else void start();

render(<App />, document.getElementById('app')!);
