-- 医疗健康数据管理系统 · SQLite 课程库 v1。建库器在同一事务中建表、导入虚构数据。
-- STRICT 使用整数分与文本业务编号；不使用浮点金额。每条连接另行开启 foreign_keys。
CREATE TABLE departments (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, phone TEXT NOT NULL,
  director TEXT NOT NULL, status INTEGER NOT NULL CHECK(status IN (0,1)), createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE staff (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, type TEXT NOT NULL,
  departmentId TEXT REFERENCES departments, phone TEXT NOT NULL UNIQUE, loginAccount TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL, passwordHash TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  lastLoginAt TEXT NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE patients (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL CHECK(length(trim(name))>0),
  gender TEXT NOT NULL CHECK(gender IN ('男','女')), phone TEXT NOT NULL UNIQUE CHECK(length(phone)=11),
  birthDate TEXT NOT NULL, allergy TEXT NOT NULL, status TEXT NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE medicines (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, spec TEXT NOT NULL, unit TEXT NOT NULL,
  priceCents INTEGER NOT NULL CHECK(priceCents>=0), stock INTEGER NOT NULL CHECK(stock>=0),
  status INTEGER NOT NULL CHECK(status IN (0,1)), createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE exam_items (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL,
  priceCents INTEGER NOT NULL CHECK(priceCents>=0), status INTEGER NOT NULL CHECK(status IN (0,1)), createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE schedules (
  id TEXT PRIMARY KEY, doctorId TEXT NOT NULL REFERENCES staff, departmentId TEXT NOT NULL REFERENCES departments,
  date TEXT NOT NULL CHECK(length(date)=10 AND date(date,'+0 days') IS date),
  period TEXT NOT NULL CHECK(period IN ('上午','下午')), "limit" INTEGER NOT NULL CHECK("limit">0),
  createdAt TEXT NOT NULL, UNIQUE(doctorId,date,period)
) STRICT;
CREATE INDEX idx_schedule_department_date ON schedules(departmentId,date);
CREATE TABLE registrations (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, patientId TEXT NOT NULL REFERENCES patients,
  scheduleId TEXT NOT NULL REFERENCES schedules, feeCents INTEGER NOT NULL CHECK(feeCents>=0),
  regStatus TEXT NOT NULL CHECK(regStatus IN ('待分诊','已完成','已退号')),
  payStatus TEXT NOT NULL CHECK(payStatus IN ('已缴费','未缴费','已退费')), createdAt TEXT NOT NULL
) STRICT;
CREATE INDEX idx_registration_patient ON registrations(patientId);
CREATE INDEX idx_registration_slot ON registrations(scheduleId,regStatus);
CREATE TRIGGER registration_capacity BEFORE INSERT ON registrations
WHEN NEW.regStatus<>'已退号' AND
  (SELECT COUNT(*) FROM registrations WHERE scheduleId=NEW.scheduleId AND regStatus<>'已退号') >=
  (SELECT "limit" FROM schedules WHERE id=NEW.scheduleId)
BEGIN SELECT RAISE(ABORT,'该排班号源已满'); END;
CREATE TRIGGER registration_capacity_update BEFORE UPDATE OF scheduleId,regStatus ON registrations
WHEN NEW.regStatus<>'已退号' AND
  (SELECT COUNT(*) FROM registrations WHERE id<>OLD.id AND scheduleId=NEW.scheduleId AND regStatus<>'已退号') >=
  (SELECT "limit" FROM schedules WHERE id=NEW.scheduleId)
BEGIN SELECT RAISE(ABORT,'该排班号源已满'); END;
CREATE TRIGGER schedule_limit_update BEFORE UPDATE OF "limit" ON schedules
WHEN NEW."limit" < (SELECT COUNT(*) FROM registrations WHERE scheduleId=OLD.id AND regStatus<>'已退号')
BEGIN SELECT RAISE(ABORT,'排班限额不能小于已用号源'); END;
CREATE TABLE visits (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, regId TEXT NOT NULL UNIQUE REFERENCES registrations,
  visitStatus TEXT NOT NULL, needHospital TEXT NOT NULL, complaint TEXT NOT NULL, history TEXT NOT NULL,
  diagnosis TEXT NOT NULL, advice TEXT NOT NULL, chargeStatus TEXT NOT NULL, dispenseStatus TEXT NOT NULL,
  reportStatus TEXT NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE prescription_lines (
  visitId TEXT NOT NULL REFERENCES visits, lineNo INTEGER NOT NULL CHECK(lineNo>0),
  medicineId TEXT NOT NULL REFERENCES medicines, medicineName TEXT NOT NULL, usage TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK(qty>0), priceCents INTEGER NOT NULL CHECK(priceCents>=0),
  amountCents INTEGER GENERATED ALWAYS AS (qty*priceCents) STORED, PRIMARY KEY(visitId,lineNo)
) STRICT;
CREATE INDEX idx_rx_medicine ON prescription_lines(medicineId);
CREATE TABLE exam_orders (
  visitId TEXT NOT NULL REFERENCES visits, examItemId TEXT NOT NULL REFERENCES exam_items,
  lineNo INTEGER NOT NULL CHECK(lineNo>0), examItemName TEXT NOT NULL, qty INTEGER NOT NULL CHECK(qty>0),
  priceCents INTEGER NOT NULL CHECK(priceCents>=0),
  amountCents INTEGER GENERATED ALWAYS AS (qty*priceCents) STORED, PRIMARY KEY(visitId,examItemId)
) STRICT;
CREATE TABLE lab_results (
  visitId TEXT NOT NULL, examItemId TEXT NOT NULL, content TEXT NOT NULL CHECK(length(trim(content))>0),
  at TEXT NOT NULL, PRIMARY KEY(visitId,examItemId),
  FOREIGN KEY(visitId,examItemId) REFERENCES exam_orders(visitId,examItemId)
) STRICT;
-- 住院、收费与库存沿用同一组主数据，避免扩展功能出现第二套患者或药品。
CREATE TABLE stocks (
  id TEXT PRIMARY KEY, medicineId TEXT NOT NULL REFERENCES medicines, batchNo TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK(qty>=0), expiry TEXT NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE fee_items (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL,
  priceCents INTEGER NOT NULL CHECK(priceCents>=0), status INTEGER NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE wards (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, departmentId TEXT NOT NULL REFERENCES departments,
  floor TEXT NOT NULL, headNurse TEXT NOT NULL, status INTEGER NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE beds (
  id TEXT PRIMARY KEY, wardId TEXT NOT NULL REFERENCES wards, code TEXT NOT NULL, type TEXT NOT NULL,
  status TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), remark TEXT NOT NULL, UNIQUE(wardId,code)
) STRICT;
CREATE TABLE admissions (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, patientId TEXT NOT NULL REFERENCES patients,
  departmentId TEXT NOT NULL REFERENCES departments, wardId TEXT NOT NULL REFERENCES wards, bedId TEXT NOT NULL REFERENCES beds,
  doctorId TEXT REFERENCES staff, depositCents INTEGER NOT NULL CHECK(depositCents>=0), status TEXT NOT NULL,
  admitAt TEXT NOT NULL, confirmAt TEXT NOT NULL, dischargeAt TEXT NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX idx_active_bed ON admissions(bedId) WHERE status IN ('待入科','在院','待结算');
CREATE UNIQUE INDEX idx_active_patient ON admissions(patientId) WHERE status IN ('待入科','在院','待结算');
CREATE TABLE inpatient_orders (
  id TEXT PRIMARY KEY, admissionId TEXT NOT NULL REFERENCES admissions, type TEXT NOT NULL,
  medicineId TEXT REFERENCES medicines, examItemId TEXT REFERENCES exam_items, feeItemId TEXT REFERENCES fee_items,
  name TEXT NOT NULL, qty INTEGER NOT NULL CHECK(qty>0), priceCents INTEGER NOT NULL CHECK(priceCents>=0),
  status TEXT NOT NULL, executedAt TEXT NOT NULL, createdAt TEXT NOT NULL,
  CHECK ((type='药品' AND medicineId IS NOT NULL AND examItemId IS NULL AND feeItemId IS NULL) OR
         (type='医技项目' AND examItemId IS NOT NULL AND medicineId IS NULL AND feeItemId IS NULL) OR
         (type='收费项目' AND feeItemId IS NOT NULL AND medicineId IS NULL AND examItemId IS NULL))
) STRICT;
CREATE TABLE settlements (
  id TEXT PRIMARY KEY, admissionId TEXT NOT NULL UNIQUE REFERENCES admissions, totalCents INTEGER NOT NULL CHECK(totalCents>=0),
  depositCents INTEGER NOT NULL CHECK(depositCents>=0), balanceCents INTEGER NOT NULL CHECK(balanceCents=depositCents-totalCents),
  status TEXT NOT NULL, settledAt TEXT NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE TABLE fee_records (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, type TEXT NOT NULL, regId TEXT REFERENCES registrations,
  visitId TEXT REFERENCES visits, admissionId TEXT REFERENCES admissions, amountCents INTEGER NOT NULL CHECK(amountCents>=0),
  status TEXT NOT NULL, paidAt TEXT NOT NULL,
  CHECK ((type='挂号费' AND regId IS NOT NULL AND visitId IS NULL AND admissionId IS NULL) OR
         (type='门诊收费' AND visitId IS NOT NULL AND regId IS NULL AND admissionId IS NULL) OR
         (type IN ('住院结算补缴','住院结算退费') AND admissionId IS NOT NULL AND regId IS NULL AND visitId IS NULL))
) STRICT;
-- 只保存原有非临床扩展的嵌套结构和元信息，如菜单、审计快照、AI 偏好与编号计数器。
CREATE TABLE app_state (name TEXT PRIMARY KEY, value TEXT NOT NULL CHECK(json_valid(value))) STRICT;

-- 预约关联视图：患者、医生、科室等信息无需重复写进诊疗行。
CREATE VIEW v_booking AS
SELECT r.*, s.doctorId, s.departmentId, s.date, s.period, coalesce(v.id,'') AS visitId
FROM registrations r JOIN schedules s ON s.id=r.scheduleId LEFT JOIN visits v ON v.regId=r.id;
-- 供课堂演示/截图的聚合视图，不返回患者姓名、电话、病史或检查结论。
CREATE VIEW v_department_activity AS
SELECT s.date AS day, d.code AS departmentCode, d.name AS departmentName,
       count(r.id) AS bookings, sum(CASE WHEN r.regStatus='已退号' THEN 1 ELSE 0 END) AS refunds,
       count(v.id) AS visits
FROM schedules s JOIN departments d ON d.id=s.departmentId
LEFT JOIN registrations r ON r.scheduleId=s.id LEFT JOIN visits v ON v.regId=r.id
GROUP BY s.date,d.id;
PRAGMA user_version=1;
