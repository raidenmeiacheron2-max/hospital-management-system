-- 每节都是可单独运行的只读 SQL；输出刻意不含患者姓名、手机号、病史或报告正文。
-- name: 五项课程业务的数据量
SELECT (SELECT count(*) FROM patients) AS patients,
       (SELECT count(*) FROM registrations) AS bookings,
       (SELECT count(*) FROM visits) AS visits,
       (SELECT count(*) FROM lab_results) AS results,
       (SELECT count(*) FROM medicines) AS medicines;

-- name: 最近有预约的科室和日期（退号保留在预约总数中）
SELECT day, departmentName, bookings, refunds, visits
FROM v_department_activity WHERE bookings>0
ORDER BY day DESC, departmentCode LIMIT 10;

-- name: 检验检查进度（以申请数为分母，不按检验数量或收费行重复计数）
SELECT i.code, i.name, count(*) AS requests, count(l.examItemId) AS issued,
       count(*)-count(l.examItemId) AS pending
FROM exam_orders e JOIN exam_items i ON i.id=e.examItemId
LEFT JOIN lab_results l ON l.visitId=e.visitId AND l.examItemId=e.examItemId
GROUP BY i.id ORDER BY requests DESC, i.code;

-- name: 已发药处方消耗（按开方时的价格计算金额，单位为分）
SELECT m.code, m.name, sum(p.qty) AS quantity, sum(p.amountCents) AS amountCents
FROM prescription_lines p JOIN visits v ON v.id=p.visitId JOIN medicines m ON m.id=p.medicineId
WHERE v.dispenseStatus='已发药' GROUP BY m.id ORDER BY quantity DESC, m.code;
