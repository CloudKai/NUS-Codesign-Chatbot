/** Mount the isolated synthetic staff preview; no student files or routes are touched. */
import { createRoot } from 'react-dom/client';
import App from './App';
import { createSyntheticStaffClient } from './api/syntheticClient';
import './staff.css';

createRoot(document.getElementById('root')!).render(<App client={createSyntheticStaffClient()} />);
