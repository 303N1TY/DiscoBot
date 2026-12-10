import { render } from 'preact';
import { App } from './app';
import { startMock } from './mock';
import { start } from './net';
import './style.css';

if (new URLSearchParams(location.search).has('mock')) startMock();
else void start();

render(<App />, document.getElementById('app')!);
