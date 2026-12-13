import { createApp } from 'vue';
import './agent';  // before the app renders, so it sees every component
import App from './App.vue';
import './styles/main.css';

createApp(App).mount('#app');
