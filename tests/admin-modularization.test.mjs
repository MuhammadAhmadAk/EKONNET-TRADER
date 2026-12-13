import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ADMIN_PAGE = path.join(process.cwd(), "src/app/admin/page.tsx");
const ADMIN_COMPONENTS_DIR = path.join(process.cwd(), "src/components/admin");

test("Admin page imports all extracted tab panel components and preserves RBAC", () => {
  const content = fs.readFileSync(ADMIN_PAGE, "utf8");
  for (const comp of [
    "OverviewPanel",
    "TelemetryPanel",
    "ReservesPanel",
    "DepositsPanel",
    "BackupsPanel",
    "SystemSettingsPanel",
  ]) {
    assert.ok(content.includes(`<${comp}`), `${comp} must be rendered in admin/page.tsx`);
  }
  assert.ok(content.includes("canAccessNav"), "RBAC canAccessNav guard must be preserved");
});

test("All extracted admin components exist", () => {
  const expected = [
    "OverviewPanel.tsx",
    "TelemetryPanel.tsx",
    "ReservesPanel.tsx",
    "DepositsPanel.tsx",
    "BackupsPanel.tsx",
    "SystemSettingsPanel.tsx",
    "AdminHeader.tsx",
    "AdminSidebar.tsx",
    "AuditLogViewer.tsx",
    "UserManagementTable.tsx",
    "KYCReviewDrawer.tsx",
    "LiveTicketsManager.tsx",
    "StaffPermissionMatrix.tsx",
    "SectionPermissionsMatrix.tsx",
    "BroadcastBoard.tsx",
    "AnalyticsForecastPanel.tsx",
    "ThreatScannerPanel.tsx",
  ];
  for (const file of expected) {
    assert.ok(
      fs.existsSync(path.join(ADMIN_COMPONENTS_DIR, file)),
      `Missing admin component: ${file}`
    );
  }
});
