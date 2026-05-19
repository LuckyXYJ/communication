import React from 'react';
import {
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  ProbeLog,
  ProbeScenario,
  runReactNativeSSEProbe,
} from '../sse/ReactNativeSSEProbe';

const scenarios: {value: ProbeScenario; label: string; hint: string}[] = [
  {value: 'success', label: 'Success', hint: 'start / update / end'},
  {value: 'bad-signature', label: 'Bad Signature', hint: 'HTTP JSON error'},
  {value: 'token-expired', label: 'Token Expired', hint: 'HTTP JSON error'},
  {value: 'business-error', label: 'Business Error', hint: 'SSE error event'},
  {
    value: 'disconnect-before-end',
    label: 'Disconnect',
    hint: 'close before end',
  },
  {value: 'no-events', label: 'No Events', hint: 'idle timeout'},
];

export function SSEProbeScreen() {
  const [url, setUrl] = React.useState('http://127.0.0.1:3001/ai/chat');
  const [running, setRunning] = React.useState(false);
  const [activeScenario, setActiveScenario] =
    React.useState<ProbeScenario | null>(null);
  const [logs, setLogs] = React.useState<ProbeLog[]>([]);
  const currentTask = React.useRef<{cancel: () => void} | null>(null);

  React.useEffect(() => {
    return () => {
      currentTask.current?.cancel();
    };
  }, []);

  const runScenario = async (scenario: ProbeScenario) => {
    currentTask.current?.cancel();
    setRunning(true);
    setActiveScenario(scenario);
    setLogs([]);

    const task = runReactNativeSSEProbe({
      url,
      scenario,
      connectionTimeoutMs: 10000,
      idleTimeoutMs: 8000,
      totalTimeoutMs: 30000,
      onLog: log => setLogs(prev => [...prev, log]),
    });

    currentTask.current = task;
    const result = await task.result;
    setLogs(prev => [
      ...prev,
      {
        at: new Date().toISOString(),
        type: 'result',
        payload: {
          scenario: result.scenario,
          hasReceivedEnd: result.hasReceivedEnd,
          logCount: result.logs.length,
        },
      },
    ]);
    setRunning(false);
    setActiveScenario(null);
  };

  const cancel = () => {
    currentTask.current?.cancel();
    setRunning(false);
    setActiveScenario(null);
  };

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentInsetAdjustmentBehavior="automatic">
        <View style={styles.header}>
          <Text style={styles.title}>SSE Verification</Text>
          <Text style={styles.subtitle}>
            Tap a scenario to create a POST SSE connection to the mock server.
          </Text>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            editable={!running}
            onChangeText={setUrl}
            placeholder="http://127.0.0.1:3001/ai/chat"
            style={styles.input}
            value={url}
          />
          <Text style={styles.note}>
            On a real device, replace 127.0.0.1 with your computer LAN IP.
          </Text>
          <Text style={styles.note}>
            Timeouts: connection 10s, idle 8s, total 30s.
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Scenarios</Text>
          {scenarios.map(item => {
            const active = activeScenario === item.value;
            return (
              <Pressable
                disabled={running}
                key={item.value}
                onPress={() => runScenario(item.value)}
                style={({pressed}) => [
                  styles.row,
                  pressed && styles.rowPressed,
                  active && styles.rowActive,
                  running && !active && styles.rowDisabled,
                ]}>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{item.label}</Text>
                  <Text style={styles.rowSubtitle}>{item.hint}</Text>
                </View>
                <Text style={styles.rowAction}>{active ? 'Running' : 'Run'}</Text>
              </Pressable>
            );
          })}

          <Pressable
            disabled={!running}
            onPress={cancel}
            style={({pressed}) => [
              styles.cancelButton,
              pressed && styles.rowPressed,
              !running && styles.rowDisabled,
            ]}>
            <Text style={styles.cancelText}>Cancel Current Connection</Text>
          </Pressable>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Logs</Text>
          <View style={styles.logBox}>
            {logs.length === 0 ? (
              <Text style={styles.emptyLog}>No logs yet.</Text>
            ) : (
              logs.map((log, index) => (
                <Text key={`${log.at}-${index}`} style={styles.logLine}>
                  {log.at} {log.type} {JSON.stringify(log.payload)}
                </Text>
              ))
            )}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F2F5FA',
  },
  header: {
    marginHorizontal: 16,
    marginTop: 16,
    gap: 10,
  },
  title: {
    color: '#111827',
    fontSize: 26,
    fontWeight: '800',
  },
  subtitle: {
    color: '#4B5563',
    fontSize: 15,
    lineHeight: 22,
  },
  input: {
    backgroundColor: '#FFFFFF',
    borderColor: '#D1D5DB',
    borderRadius: 14,
    borderWidth: 1,
    color: '#111827',
    fontSize: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  note: {
    color: '#6B7280',
    fontSize: 13,
    lineHeight: 18,
  },
  section: {
    marginHorizontal: 16,
    marginTop: 20,
    gap: 10,
  },
  sectionTitle: {
    color: '#6B7280',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.3,
    marginLeft: 4,
    textTransform: 'uppercase',
  },
  row: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  rowPressed: {
    opacity: 0.75,
  },
  rowActive: {
    backgroundColor: '#EEF6FF',
  },
  rowDisabled: {
    opacity: 0.45,
  },
  rowText: {
    flex: 1,
    gap: 4,
    paddingRight: 12,
  },
  rowTitle: {
    color: '#111827',
    fontSize: 16,
    fontWeight: '700',
  },
  rowSubtitle: {
    color: '#6B7280',
    fontSize: 13,
  },
  rowAction: {
    color: '#0A84FF',
    fontSize: 13,
    fontWeight: '800',
  },
  cancelButton: {
    alignItems: 'center',
    backgroundColor: '#111827',
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 15,
  },
  cancelText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  logBox: {
    backgroundColor: '#111827',
    borderRadius: 14,
    minHeight: 240,
    padding: 12,
  },
  emptyLog: {
    color: '#9CA3AF',
    fontSize: 13,
  },
  logLine: {
    color: '#E5E7EB',
    fontFamily: 'Menlo',
    fontSize: 11,
    lineHeight: 16,
    marginBottom: 8,
  },
});
