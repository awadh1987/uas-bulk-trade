-- Phase D: Tenant Team Chat, Attachments & Notifications
-- Purely additive migration (safe across public and any existing tenant_* schemas).

CREATE TABLE IF NOT EXISTS "TeamChatChannel" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tenantSlug" TEXT NOT NULL DEFAULT 'default',
  "code" TEXT NOT NULL,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "channelType" TEXT NOT NULL DEFAULT 'PUBLIC',
  "linkedEntityType" TEXT,
  "linkedEntityId" TEXT,
  "linkedEntityRef" TEXT,
  "createdById" TEXT,
  "isArchived" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_code_key" ON "TeamChatChannel"("tenantSlug", "code");
CREATE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_channelType_isArchived_idx" ON "TeamChatChannel"("tenantSlug", "channelType", "isArchived");
CREATE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_linkedEntityType_linkedEntityId_idx" ON "TeamChatChannel"("tenantSlug", "linkedEntityType", "linkedEntityId");

CREATE TABLE IF NOT EXISTS "TeamChatMember" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "channelId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "role" TEXT NOT NULL DEFAULT 'MEMBER',
  "lastReadAt" TIMESTAMP(3),
  "muted" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeamChatMember_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "TeamChatChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "TeamChatMember_channelId_userId_key" ON "TeamChatMember"("channelId", "userId");
CREATE INDEX IF NOT EXISTS "TeamChatMember_userId_muted_idx" ON "TeamChatMember"("userId", "muted");

CREATE TABLE IF NOT EXISTS "TeamChatMessage" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tenantSlug" TEXT NOT NULL DEFAULT 'default',
  "channelId" TEXT NOT NULL,
  "senderId" TEXT NOT NULL,
  "senderName" TEXT NOT NULL DEFAULT '',
  "senderRole" TEXT NOT NULL DEFAULT '',
  "body" TEXT NOT NULL,
  "mentionsJson" TEXT,
  "linkedEntityType" TEXT,
  "linkedEntityId" TEXT,
  "linkedEntityRef" TEXT,
  "replyToMessageId" TEXT,
  "editedAt" TIMESTAMP(3),
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeamChatMessage_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "TeamChatChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "TeamChatMessage_channelId_createdAt_idx" ON "TeamChatMessage"("channelId", "createdAt");
CREATE INDEX IF NOT EXISTS "TeamChatMessage_tenantSlug_linkedEntityType_linkedEntityId_idx" ON "TeamChatMessage"("tenantSlug", "linkedEntityType", "linkedEntityId");
CREATE INDEX IF NOT EXISTS "TeamChatMessage_senderId_createdAt_idx" ON "TeamChatMessage"("senderId", "createdAt");

CREATE TABLE IF NOT EXISTS "TeamChatAttachment" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tenantSlug" TEXT NOT NULL DEFAULT 'default',
  "channelId" TEXT,
  "messageId" TEXT,
  "fileName" TEXT NOT NULL,
  "storedPath" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "fileSizeBytes" INTEGER NOT NULL,
  "attachmentKind" TEXT NOT NULL DEFAULT 'PDF',
  "sha256" TEXT NOT NULL,
  "summaryJson" TEXT,
  "uploadedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeamChatAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "TeamChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "TeamChatAttachment_tenantSlug_channelId_createdAt_idx" ON "TeamChatAttachment"("tenantSlug", "channelId", "createdAt");
CREATE INDEX IF NOT EXISTS "TeamChatAttachment_messageId_idx" ON "TeamChatAttachment"("messageId");
CREATE INDEX IF NOT EXISTS "TeamChatAttachment_uploadedById_createdAt_idx" ON "TeamChatAttachment"("uploadedById", "createdAt");

DO $$
DECLARE
  sch TEXT;
BEGIN
  FOR sch IN
    SELECT schema_name
    FROM information_schema.schemata
    WHERE schema_name LIKE 'tenant_%'
  LOOP
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I."TeamChatChannel" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantSlug" TEXT NOT NULL DEFAULT ''default'',
        "code" TEXT NOT NULL,
        "nameAr" TEXT NOT NULL,
        "nameEn" TEXT NOT NULL,
        "channelType" TEXT NOT NULL DEFAULT ''PUBLIC'',
        "linkedEntityType" TEXT,
        "linkedEntityId" TEXT,
        "linkedEntityRef" TEXT,
        "createdById" TEXT,
        "isArchived" BOOLEAN NOT NULL DEFAULT false,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )',
      sch
    );
    EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_code_key" ON %I."TeamChatChannel"("tenantSlug", "code")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_channelType_isArchived_idx" ON %I."TeamChatChannel"("tenantSlug", "channelType", "isArchived")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatChannel_tenantSlug_linkedEntityType_linkedEntityId_idx" ON %I."TeamChatChannel"("tenantSlug", "linkedEntityType", "linkedEntityId")', sch);

    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I."TeamChatMember" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "channelId" TEXT NOT NULL,
        "userId" TEXT NOT NULL,
        "role" TEXT NOT NULL DEFAULT ''MEMBER'',
        "lastReadAt" TIMESTAMP(3),
        "muted" BOOLEAN NOT NULL DEFAULT false,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TeamChatMember_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES %I."TeamChatChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE
      )',
      sch,
      sch
    );
    EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS "TeamChatMember_channelId_userId_key" ON %I."TeamChatMember"("channelId", "userId")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatMember_userId_muted_idx" ON %I."TeamChatMember"("userId", "muted")', sch);

    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I."TeamChatMessage" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantSlug" TEXT NOT NULL DEFAULT ''default'',
        "channelId" TEXT NOT NULL,
        "senderId" TEXT NOT NULL,
        "senderName" TEXT NOT NULL DEFAULT '''',
        "senderRole" TEXT NOT NULL DEFAULT '''',
        "body" TEXT NOT NULL,
        "mentionsJson" TEXT,
        "linkedEntityType" TEXT,
        "linkedEntityId" TEXT,
        "linkedEntityRef" TEXT,
        "replyToMessageId" TEXT,
        "editedAt" TIMESTAMP(3),
        "deletedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TeamChatMessage_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES %I."TeamChatChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE
      )',
      sch,
      sch
    );
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatMessage_channelId_createdAt_idx" ON %I."TeamChatMessage"("channelId", "createdAt")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatMessage_tenantSlug_linkedEntityType_linkedEntityId_idx" ON %I."TeamChatMessage"("tenantSlug", "linkedEntityType", "linkedEntityId")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatMessage_senderId_createdAt_idx" ON %I."TeamChatMessage"("senderId", "createdAt")', sch);

    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I."TeamChatAttachment" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tenantSlug" TEXT NOT NULL DEFAULT ''default'',
        "channelId" TEXT,
        "messageId" TEXT,
        "fileName" TEXT NOT NULL,
        "storedPath" TEXT NOT NULL,
        "mimeType" TEXT NOT NULL,
        "fileSizeBytes" INTEGER NOT NULL,
        "attachmentKind" TEXT NOT NULL DEFAULT ''PDF'',
        "sha256" TEXT NOT NULL,
        "summaryJson" TEXT,
        "uploadedById" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TeamChatAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES %I."TeamChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE
      )',
      sch,
      sch
    );
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatAttachment_tenantSlug_channelId_createdAt_idx" ON %I."TeamChatAttachment"("tenantSlug", "channelId", "createdAt")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatAttachment_messageId_idx" ON %I."TeamChatAttachment"("messageId")', sch);
    EXECUTE format('CREATE INDEX IF NOT EXISTS "TeamChatAttachment_uploadedById_createdAt_idx" ON %I."TeamChatAttachment"("uploadedById", "createdAt")', sch);
  END LOOP;
END $$;
