"""Fresh telemetry frames for the dashboard charts; no serial hardware required."""
import io
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import serial_bridge


class LiveTelemetryTests(unittest.TestCase):
    def test_valid_and_invalid_frames(self):
        valid = serial_bridge.parse_live_telemetry('[Live Stream] IR: 35000 | BPM: 76.8 | SpO2: 97.5 % | valid=1 | GSR: 1.3672 uS | Active=1')
        self.assertEqual(valid, {'bpm': 76.8, 'spo2': 97.5, 'spo2Valid': True, 'gsr': 1.3672})
        invalid = serial_bridge.parse_live_telemetry('[Live Stream] IR: 0 | BPM: 0 | SpO2: 97 % | valid=0 | GSR: null | Active=1')
        self.assertEqual(invalid, {'bpm': None, 'spo2': None, 'spo2Valid': False, 'gsr': None})
        self.assertIsNone(serial_bridge.parse_live_telemetry('[DBG] BPM: 99 | GSR_mean=4'))

    def test_silent_serial_does_not_repost_old_readings(self):
        lines = iter([b'[Live Stream] BPM: 72 | SpO2: 98 | valid=1 | GSR: 5 uS\n', b'', b'', b'[Live Stream] BPM: null | SpO2: null | valid=0 | GSR: null\n'])

        class Port:
            def readline(self):
                try:
                    return next(lines)
                except StopIteration:
                    raise KeyboardInterrupt

        class Response:
            status_code = 200
            def json(self):
                return {'command': None}

        with patch.object(sys, 'argv', ['serial_bridge.py', 'TEST']), \
                patch.object(sys, 'stdout', io.StringIO()), \
                patch.object(serial_bridge.serial, 'Serial', return_value=Port()), \
                patch.object(serial_bridge.requests, 'post', return_value=Response()) as post, \
                patch.object(serial_bridge.requests, 'get', return_value=Response()), \
                patch.object(serial_bridge.time, 'time', side_effect=[100, 100.3, 100.6, 100.9]):
            serial_bridge.main()
        self.assertEqual(post.call_count, 2, 'Only two actual frames reached the API')
        self.assertEqual(post.call_args_list[0].kwargs['json']['bpm'], 72)
        self.assertIsNone(post.call_args_list[1].kwargs['json']['bpm'])
        self.assertIsNone(post.call_args_list[1].kwargs['json']['gsr'])


if __name__ == '__main__':
    unittest.main()
