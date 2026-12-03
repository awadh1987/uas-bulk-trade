-- CreateTable
CREATE TABLE "LicenseSeatDeviceRequest" (
    "id" TEXT NOT NULL,
    "licenseId" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "hwid" TEXT NOT NULL,
    "deviceName" TEXT NOT NULL DEFAULT '',
    "platform" TEXT NOT NULL,
    "userAgent" TEXT NOT NULL DEFAULT '',
    "ipAddress" TEXT NOT NULL DEFAULT '',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,

    CONSTRAINT "LicenseSeatDeviceRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LicenseSeatDeviceRequest_licenseId_userEmail_platform_hwid_key" ON "LicenseSeatDeviceRequest"("licenseId", "userEmail", "platform", "hwid");

-- CreateIndex
CREATE INDEX "LicenseSeatDeviceRequest_licenseId_status_idx" ON "LicenseSeatDeviceRequest"("licenseId", "status");
