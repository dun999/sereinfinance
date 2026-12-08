import math
import unittest

from serein_model import months_to_repay, months_to_repay_accrue


class RecoveryTest(unittest.TestCase):
    def test_repaid_debt_has_no_remaining_lock(self):
        for estimate in (months_to_repay, months_to_repay_accrue):
            for principal in (0, 20_000):
                for apy in (-0.01, 0, 0.12):
                    with self.subTest(estimate=estimate.__name__, principal=principal, apy=apy):
                        self.assertEqual(estimate(0, principal, apy), 0)

    def test_positive_debt_needs_positive_yield_and_principal(self):
        for estimate in (months_to_repay, months_to_repay_accrue):
            for principal, apy in [(0, 0.12), (20_000, 0), (20_000, -0.01)]:
                with self.subTest(estimate=estimate.__name__, principal=principal, apy=apy):
                    self.assertIsNone(estimate(100, principal, apy))

    def test_recovery_uses_the_cash_rate_of_a_swept_deposit(self):
        for annual_cash_rate, expected_months in [(0.03, 48), (0.06, 24), (0.12, 12)]:
            apy = math.expm1(annual_cash_rate)
            self.assertAlmostEqual(months_to_repay(2_400, 20_000, apy), expected_months)
            self.assertLess(months_to_repay_accrue(2_400, 20_000, apy), expected_months)
