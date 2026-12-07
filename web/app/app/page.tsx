import { APP_ENABLED } from "@/lib/app-config";
import ComingSoon from "@/components/app/ComingSoon";
import DApp from "@/components/app/DApp";

export default function AppPage() {
  return APP_ENABLED ? <DApp /> : <ComingSoon />;
}
