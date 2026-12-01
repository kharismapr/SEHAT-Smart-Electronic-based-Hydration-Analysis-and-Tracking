import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from signal_protocol import SignalStream, parse_live_signal_line, parse_signal_line


class SignalProtocolTests(unittest.TestCase):
    def test_values_are_preserved(self):
        self.assertEqual(parse_signal_line('SIG,12,240,103456,2.345678,1'), {
            'seq': 12, 'ms': 240, 'ir': 103456, 'gsr': 2.345678, 'active': True
        })

    def test_missing_values_remain_missing(self):
        sample = parse_signal_line('SIG,13,260,null,null,0')
        self.assertIsNone(sample['ir'])
        self.assertIsNone(sample['gsr'])
        self.assertFalse(sample['active'])

    def test_unrelated_or_malformed_lines_do_not_become_samples(self):
        for line in ('LIVE | BPM=72 | IR=100000', 'SIG,1,20,100000,NaN,1',
                     'SIG,1,20,262143,1,1', 'SIG,-1,20,100000,1,1',
                     'SIG,1,20,100000,0,1', 'SIG,1,20,100000,1,yes',
                     'SIG,1,20,100000,1', 'SIG,1,4294967296,100000,1,1'):
            with self.subTest(line=line):
                self.assertIsNone(parse_signal_line(line))

    def test_actual_live_line_preserves_ir_gsr_and_recording_state(self):
        line = '[Live Stream] IR: 31060 | BPM: 76.8 | SpO2: null | valid=0 | GSR: 1.3672 uS | Active=0'
        self.assertEqual(parse_live_signal_line(line), {'ir': 31060, 'gsr': 1.3672, 'active': False})
        self.assertEqual(parse_live_signal_line('LIVE | IR=104321 | GSR_us=2.345678 | Active=1'),
                         {'ir': 104321, 'gsr': 2.345678, 'active': True})

    def test_live_without_ppg_keeps_real_gsr_sample(self):
        self.assertEqual(parse_live_signal_line('[Live Stream] IR: 0 | GSR: 0.2762 uS | Active=0'),
                         {'ir': None, 'gsr': 0.2762, 'active': False})
        self.assertEqual(parse_live_signal_line('[Live Stream] IR: null | GSR: null | Active=1'),
                         {'ir': None, 'gsr': None, 'active': True})

    def test_no_trace_from_summary_or_invalid_live_fields(self):
        for line in ('BPM=72 | GSR=2 | Active=1', 'LIVE | IR=100000 | GSR=2',
                     '[Live Stream] IR: 100000 | GSR: NaN | Active=1',
                     '[Live Stream] IR: 262143 | GSR: 2 | Active=1',
                     '[Live Stream] IR: 100000 | GSR: -2 | Active=1'):
            with self.subTest(line=line):
                self.assertIsNone(parse_live_signal_line(line))

    def test_live_timestamps_are_serial_arrival_times_with_no_upsampling(self):
        stream = SignalStream()
        for now_ms in (1000, 1257, 1518):
            self.assertTrue(stream.add_line('LIVE | IR=104321 | GSR_us=2.345678 | Active=1', now_ms))
        self.assertEqual(stream.sample_period_ms, 250)
        self.assertEqual([sample['ms'] for sample in stream.samples], [1000, 1257, 1518])
        self.assertEqual([sample['seq'] for sample in stream.samples], [0, 1, 2])
        self.assertEqual(len(stream.samples), 3, 'Only the three received readings exist')

    def test_raw_priority_and_source_switches_do_not_mix_traces(self):
        stream = SignalStream()
        live = 'LIVE | IR=104321 | GSR_us=2.345678 | Active=1'
        stream.add_line(live, 1000)
        live_id = stream.stream_id
        stream.add_line('SIG,0,120,103456,2.345678,1', 1100)
        self.assertNotEqual(stream.stream_id, live_id)
        self.assertEqual(stream.sample_period_ms, 20)
        self.assertEqual(stream.samples[0]['ms'], 120, 'Raw device clock is preserved')
        self.assertFalse(stream.add_line(live, 1250), 'Do not count live summaries alongside raw samples')
        self.assertEqual(len(stream.samples), 1)
        raw_id = stream.stream_id
        stream.add_line(live, 3100)
        self.assertNotEqual(stream.stream_id, raw_id)
        self.assertEqual(len(stream.samples), 1)
        self.assertEqual(stream.samples[0]['ms'], 3100)
        self.assertEqual(stream.sample_period_ms, 250)

    def test_restart_and_pending_batch_are_bounded(self):
        stream = SignalStream()
        for seq in range(300):
            stream.add_line(f'SIG,{seq},{seq * 20},103456,2,1', seq * 20)
        self.assertEqual(len(stream.samples), 256)
        previous_id = stream.stream_id
        stream.add_line('SIG,0,20,103456,2,1', 6500)
        self.assertNotEqual(stream.stream_id, previous_id)
        self.assertEqual(len(stream.samples), 1)
        stream.reset()
        self.assertEqual(stream.samples, [])


if __name__ == '__main__':
    unittest.main()
