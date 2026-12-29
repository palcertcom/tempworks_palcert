CREATE TABLE ao_catalog (
  tenant text NOT NULL, kind text NOT NULL CHECK (kind IN ('JOB','APPOINTMENT')),
  code text NOT NULL, label text NOT NULL, active boolean NOT NULL,
  revision integer NOT NULL CHECK (revision>0), PRIMARY KEY(tenant,kind,code)
);
CREATE UNIQUE INDEX ao_catalog_name ON ao_catalog (tenant,kind,lower(label));
CREATE TABLE ao_preferences (
  tenant text NOT NULL, kind text NOT NULL CHECK (kind IN ('CALENDAR','EXPIRY','HOLD','RETENTION','CATEGORY','AGENCY')),
  subject text NOT NULL, value jsonb NOT NULL, revision integer NOT NULL CHECK (revision>0),
  PRIMARY KEY(tenant,kind,subject)
);
CREATE TABLE ao_contract_files (
  tenant text NOT NULL, contract uuid NOT NULL, document text NOT NULL, kind text NOT NULL CHECK (kind IN ('CONTRACT','TERMINATION')),
  PRIMARY KEY(tenant,contract,kind), UNIQUE(tenant,document)
);
CREATE TABLE ao_reopenings (
  tenant text NOT NULL, assignment text NOT NULL, previous text NOT NULL, resumed text NOT NULL, reason text NOT NULL,
  PRIMARY KEY(tenant,assignment,resumed), UNIQUE(tenant,previous)
);
CREATE TABLE ao_agenda (
  tenant text NOT NULL, id uuid NOT NULL, kind text NOT NULL CHECK (kind IN ('PROCUREMENT','NOTE','APPOINTMENT')),
  subject text NOT NULL, recipient text NOT NULL, due_at timestamptz(6) NOT NULL,
  interval_days integer CHECK (interval_days>=1 AND interval_days<=365), monthly boolean NOT NULL,
  ends_at timestamptz(6), anchor_day integer NOT NULL CHECK (anchor_day>=1 AND anchor_day<=31),
  active boolean NOT NULL, PRIMARY KEY(tenant,id)
);
CREATE UNIQUE INDEX ao_agenda_live ON ao_agenda(tenant,kind,subject,recipient) WHERE active;
CREATE TABLE ao_events (
  tenant text NOT NULL, id uuid NOT NULL, actor text NOT NULL, operation text NOT NULL, subject text NOT NULL,
  recorded timestamptz(6) NOT NULL, PRIMARY KEY(tenant,id)
);
