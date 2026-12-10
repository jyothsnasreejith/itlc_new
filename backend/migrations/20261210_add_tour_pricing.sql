-- Run once. Stores editable tour pricing per audience (member/guest).
CREATE TABLE IF NOT EXISTS tour_pricing (
    audience VARCHAR(10) PRIMARY KEY,
    single_rate DECIMAL(10, 2) NOT NULL,
    double_rate DECIMAL(10, 2) NOT NULL,
    triple_rate DECIMAL(10, 2) NOT NULL,
    four_rate DECIMAL(10, 2) NOT NULL,
    child_with_bed_rate DECIMAL(10, 2) NOT NULL,
    child_without_bed_rate DECIMAL(10, 2) NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO tour_pricing (audience, single_rate, double_rate, triple_rate, four_rate, child_with_bed_rate, child_without_bed_rate)
VALUES
    ('member', 5500, 3750, 3000, 2900, 2200, 1800),
    ('guest', 5500, 3750, 3000, 2900, 2200, 1800)
ON DUPLICATE KEY UPDATE audience = audience;
