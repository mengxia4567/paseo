import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { RoomsScreen } from "@/screens/rooms-screen";

export default function RoomsRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <RoomsScreen />
    </HostRouteBootstrapBoundary>
  );
}
