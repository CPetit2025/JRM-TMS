import { AppLayout } from "@/components/layout/app-layout";
import { ReasonDialogHost } from "@/components/ui/reason-dialog";
import { GuiaDuplicadaHost } from "@/components/documentario/GuiaDuplicada";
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
      <GuiaDuplicadaHost />
    </NotificationProvider>
  );
}
