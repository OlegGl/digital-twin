import { redirect } from 'next/navigation';

// Real-world data now lives inside the dashboard, the 3D view and the alerts
// page. Old links to this address land on the dashboard.
export default function RealWorldPage() {
  redirect('/dashboard');
}
