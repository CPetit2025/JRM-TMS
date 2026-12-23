import { AppLayout } from "@/components/layout/app-layout";
import { ReasonDialogHost } from "@/components/ui/reason-dialog";
import NotificationProvider from "@/components/NotificationProvider";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <NotificationProvider role="admin">
      <AppLayout>{children}</AppLayout>
      <ReasonDialogHost />
    </NotificationProvider>
  );
}
