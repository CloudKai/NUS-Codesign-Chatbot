/** Live staff entry: same-origin cookie client, `/auth/me` bootstrap, role gate. */
import './theme';
import { createRoot } from 'react-dom/client';
import { RealStaffShell } from './RealStaffShell';
import { createStaffApi } from './api/httpClient';
import './staff.css';

createRoot(document.getElementById('root')!).render(<RealStaffShell api={createStaffApi()} />);
