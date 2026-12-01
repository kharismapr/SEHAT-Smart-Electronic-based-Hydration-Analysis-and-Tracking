"""Exercise the real bridge loop with recorded serial messages and intercepted HTTP."""
import copy
import io
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import serial_bridge


class SerialBridgeSignalTests(unittest.TestCase):
    def test_received_live_lines_reach_signal_payload_without_fabricated_samples(self):
        lines = iter([
            b'[Live Stream] IR: 31060 | BPM: 76.8 | SpO2: null | valid=0 | GSR: 1.3672 uS | Active=0\n',
            b'[Live Stream] IR: 0 | BPM: 0.0 | SpO2: null | valid=0 | GSR: 0.2762 uS | Active=0\n',
        ])
        payloads = []

        class Port:
            def readline(self):
                try:
                    return next(lines)
                except StopIteration:
                    raise KeyboardInterrupt

        class Response:
            ok = True
            status_code = 200

            def json(self):
                return {'command': None}

        def post(url, json, **_kwargs):
            self.assertTrue(url.endswith('/telemetry/live'), 'No measurement-history writes')
            payloads.append(copy.deepcopy(json))
            return Response()

        with patch.object(sys, 'argv', ['serial_bridge.py', 'TEST']), \
                patch.object(sys, 'stdout', io.StringIO()), \
                patch.object(serial_bridge.serial, 'Serial', return_value=Port()), \
                patch.object(serial_bridge.requests, 'post', side_effect=post), \
                patch.object(serial_bridge.requests, 'get', return_value=Response()), \
                patch.object(serial_bridge.time, 'time', side_effect=[100, 100.26]), \
                patch('signal_protocol.time.monotonic_ns', side_effect=[1_000_000_000, 1_257_000_000]):
            serial_bridge.main()

        self.assertEqual(len(payloads), 2)
        samples = [sample for payload in payloads for sample in payload['signalSamples']]
        self.assertEqual(samples, [
            {'seq': 0, 'ms': 1000, 'ir': 31060, 'gsr': 1.3672, 'active': False},
            {'seq': 1, 'ms': 1257, 'ir': None, 'gsr': 0.2762, 'active': False},
        ])
        self.assertTrue(all(payload['signalSamplePeriodMs'] == 250 for payload in payloads))
        self.assertEqual(payloads[0]['signalStreamId'], payloads[1]['signalStreamId'])


if __name__ == '__main__':
    unittest.main()
