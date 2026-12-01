import './styles.css';
import { App } from './ui/app';

const root = document.getElementById('app');
if (!root) throw new Error('#app 요소가 없습니다.');
new App(root);
