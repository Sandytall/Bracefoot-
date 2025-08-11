import React, { useState, useEffect, useRef } from 'react';
import { Wifi, User, Calendar, TrendingUp, AlertTriangle, CheckCircle, Bluetooth, Smartphone, Clock, BarChart3, Users, LogOut } from 'lucide-react';

// Firebase Integration
import { initializeApp } from 'firebase/app';
import { getDatabase, ref, set, onValue, update, push, get } from 'firebase/database';

// Replace with your actual Firebase configuration
const firebaseConfig = {
    apiKey: "AIzaSyBMwERbH3CajT3vRS7HsOPWE_xRIBs4zPE",
    authDomain: "bracefoot.firebaseapp.com",
    databaseURL: "https://bracefoot-default-rtdb.asia-southeast1.firebasedatabase.app/",
    projectId: "bracefoot",
    storageBucket: "bracefoot.firebasestorage.app",
    messagingSenderId: "465342793157",
    appId: "1:465342793157:web:fcf05f107e6e66cd2df7ac",
    measurementId: "G-E418YV14GG"
  };

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const database = getDatabase(app);

/*
  --- IMPORTANT BLE UUIDs ---
  Replace these with the service and characteristic UUIDs your ESP32 uses.
  If you used the example ESP32 BLE code previously, it used:
    SERVICE_UUID = "0000ffe0-0000-1000-8000-00805f9b34fb"
    CHARACTERISTIC_UUID = "0000ffe1-0000-1000-8000-00805f9b34fb"
  Otherwise inspect your ESP32 BLE code and update the values below.
*/
const SERVICE_UUID = '0000ffe0-0000-1000-8000-00805f9b34fb';
const CHARACTERISTIC_UUID = '0000ffe1-0000-1000-8000-00805f9b34fb';

const App = () => {
  const [userType, setUserType] = useState(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  const [bluetoothConnected, setBluetoothConnected] = useState(false);
  const [deviceData, setDeviceData] = useState(null);
  const [patients, setPatients] = useState([]);
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [loading, setLoading] = useState(false);
  const [complianceData, setComplianceData] = useState([]);
  const [showSignUp, setShowSignUp] = useState(false);

  // keep references to GATT server/characteristic so we can disconnect cleanly
  const gattServerRef = useRef(null);
  const characteristicRef = useRef(null);
  const deviceRef = useRef(null);

  // --------- Authentication (existing) ----------
  // Patient Login with Firebase
  const handlePatientLogin = async (name, patientId) => {
    setLoading(true);
    try {
      const patientRef = ref(database, `patients/${patientId}`);
      const snapshot = await get(patientRef);
      const data = snapshot.val();
      if (data && data.name && data.name.toLowerCase().includes(name.toLowerCase())) {
        setCurrentUser({ ...data, id: patientId });
        setIsLoggedIn(true);
      } else {
        alert('Invalid patient credentials');
      }
    } catch (error) {
      alert('Error connecting to database. Please try again.');
      console.error(error);
    } finally {
      setLoading(false);
    }
  };

  // Doctor Login with Firebase
  const handleDoctorLogin = async (name, doctorId) => {
    setLoading(true);
    try {
      const doctorRef = ref(database, `doctors/${doctorId}`);
      const snapshot = await get(doctorRef);
      const data = snapshot.val();
  
      if (data && data.name && data.name.toLowerCase().includes(name.toLowerCase())) {
        setCurrentUser({ ...data, id: doctorId, type: 'doctor' });
        setIsLoggedIn(true);
  
        // ✅ Fetch ALL patients (not just assigned ones)
        const patientsRef = ref(database, 'patients');
        const patientsSnapshot = await get(patientsRef);
        const allPatients = patientsSnapshot.val() || {};
        setPatients(Object.keys(allPatients).map(id => ({ id, ...allPatients[id] })));
  
      } else {
        alert('Invalid doctor credentials');
      }
    } catch (error) {
      alert('Error connecting to database. Please try again.');
      console.error(error);
    } finally {
      setLoading(false);
    }
  };
  

  // Load Doctor's Patients from Firebase
  const loadDoctorPatients = (patientIds) => {
    const loadedPatients = [];
    let completedRequests = 0;
    const patientIdArray = Object.values(patientIds || {});

    if (patientIdArray.length === 0) {
      setPatients([]);
      return;
    }

    patientIdArray.forEach((patientId) => {
      const patientRef = ref(database, `patients/${patientId}`);
      onValue(patientRef, (snapshot) => {
        const data = snapshot.val();
        if (data) {
          loadedPatients.push({ ...data, id: patientId });
        }
        completedRequests++;
        if (completedRequests === patientIdArray.length) {
          setPatients(loadedPatients);
        }
      }, { onlyOnce: true });
    });
  };

  // Save Device Data to Firebase
  const saveDeviceData = async (patientId, data) => {
    try {
      const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
      const dataRef = ref(database, `patients/${patientId}/complianceData/${today}`);
      
      const complianceValue = Math.min(100, Math.round((data.hoursWorn / 10) * 100));
      
      await set(dataRef, {
        hours: data.hoursWorn,
        compliance: complianceValue,
        timestamp: new Date().toISOString(),
        battery: data.battery || null
      });

      // Update last updated timestamp and current stats
      const patientRef = ref(database, `patients/${patientId}`);
      await update(patientRef, {
        lastUpdated: new Date().toISOString(),
        currentHours: data.hoursWorn,
        currentCompliance: complianceValue
      });
    } catch (err) {
      console.error('Failed saving device data:', err);
    }
  };

  // Load compliance data for charts
  const loadComplianceData = (patientId) => {
    const dataRef = ref(database, `patients/${patientId}/complianceData`);
    
    onValue(dataRef, (snapshot) => {
      const data = snapshot.val();
      if (data) {
        const dataArray = Object.entries(data).map(([date, values]) => ({
          date,
          ...values
        }));
        setComplianceData(dataArray);
      } else {
        setComplianceData([]);
      }
    }, { onlyOnce: true });
  };

  // --------- Web Bluetooth integration ----------
  // Parse a payload string from device and map to the shape you expect
  const parseDevicePayload = (payloadString) => {
    // Expected payload formats vary depending on the ESP32 firmware.
    // Common approach: simple JSON string from device like:
    //  {"hoursWorn":5.4,"battery":85}
    // We'll try JSON parse first; fall back to naive parse if not JSON.
    if (!payloadString) return null;
    payloadString = payloadString.trim();
    try {
      const parsed = JSON.parse(payloadString);
      // Ensure numeric hoursWorn available
      if (typeof parsed.hoursWorn === 'number') return parsed;
      // If payload has "hours" or "usage" keys, map accordingly
      if (parsed.hours) {
        return { hoursWorn: Number(parsed.hours), battery: parsed.battery || null };
      }
    } catch (e) {
      // not JSON — try to parse "hours:5.4,battery:85" style
      try {
        const pairs = payloadString.split(/[,\n;]/).map(s => s.trim());
        const obj = {};
        pairs.forEach(p => {
          const [k, v] = p.split(':').map(x => x && x.trim());
          if (k && v !== undefined) {
            const num = Number(v);
            obj[k] = isNaN(num) ? v : num;
          }
        });
        if (Object.keys(obj).length) {
          return {
            hoursWorn: obj.hoursWorn || obj.hours || obj.usage || null,
            battery: obj.battery || obj.batt || null
          };
        }
      } catch (e2) {
        console.warn('Fallback parse failed', e2);
      }
    }
    return null;
  };

  const handleCharacteristicValue = async (event) => {
    try {
      const value = event.target ? event.target.value : event; // some libs differ
      // value is a DataView
      const decoder = new TextDecoder('utf-8');
      const text = decoder.decode(value);
      console.log('BLE raw payload:', text);
      const parsed = parseDevicePayload(text);

      if (parsed && parsed.hoursWorn != null) {
        const newData = {
          hoursWorn: Number(parsed.hoursWorn),
          battery: parsed.battery != null ? Number(parsed.battery) : undefined,
          timestamp: new Date().toLocaleString()
        };
        setDeviceData(newData);

        if (currentUser && currentUser.id) {
          await saveDeviceData(currentUser.id, newData);
          loadComplianceData(currentUser.id);
        }
      } else {
        console.warn('Parsed payload missing hoursWorn, payload:', parsed);
      }
    } catch (err) {
      console.error('Error handling characteristic value:', err);
    }
  };

  // Connect using Web Bluetooth
  const connectToESP32 = async () => {
    if (!navigator.bluetooth) {
      alert('Web Bluetooth API is not available in this browser. Use Chrome/Edge on desktop or Android.');
      return;
    }

    setLoading(true);
    try {
      // We request the device. You can narrow filters if you know the name or service.
      const device = await navigator.bluetooth.requestDevice({
        // optionalServices must include the service UUID that has the characteristic you want.
        acceptAllDevices: true,
        optionalServices: [SERVICE_UUID]
      });

      deviceRef.current = device;

      device.addEventListener('gattserverdisconnected', onDeviceDisconnected);

      const server = await device.gatt.connect();
      gattServerRef.current = server;

      // Get service and characteristic
      const service = await server.getPrimaryService(SERVICE_UUID);
      const characteristic = await service.getCharacteristic(CHARACTERISTIC_UUID);
      characteristicRef.current = characteristic;

      // Prefer notifications if supported
      if (characteristic.properties.notify) {
        await characteristic.startNotifications();
        characteristic.addEventListener('characteristicvaluechanged', handleCharacteristicValue);
        console.log('Subscribed to notifications from characteristic');
      } else if (characteristic.properties.read) {
        // Fallback: read once
        const value = await characteristic.readValue();
        // wrap into an object similar to event.target.value
        await handleCharacteristicValue({ target: { value } });
      } else {
        alert('Characteristic has neither notify nor read properties.');
      }

      setBluetoothConnected(true);
      alert(`Connected to ${device.name || 'ESP32 device'}`);
    } catch (err) {
      console.error('Bluetooth connection failed:', err);
      alert('Bluetooth connection failed: ' + (err.message || err));
      setBluetoothConnected(false);
      // If any partial connection exists, cleanup
      cleanupBleConnection();
    } finally {
      setLoading(false);
    }
  };

  const onDeviceDisconnected = (evt) => {
    console.log('Device disconnected', evt);
    setBluetoothConnected(false);
    // remove handlers
    cleanupBleConnection();
  };

  const cleanupBleConnection = async () => {
    try {
      if (characteristicRef.current) {
        try {
          characteristicRef.current.removeEventListener('characteristicvaluechanged', handleCharacteristicValue);
          if (characteristicRef.current.stopNotifications) {
            await characteristicRef.current.stopNotifications();
          }
        } catch (e) { /* ignore */ }
        characteristicRef.current = null;
      }
      if (gattServerRef.current && gattServerRef.current.connected) {
        try { gattServerRef.current.disconnect(); } catch (e) { /* ignore */ }
      }
      gattServerRef.current = null;
      deviceRef.current = null;
    } catch (err) {
      console.warn('cleanup error', err);
    }
  };

  // Simpler disconnect function (callable from UI)
  const disconnectBluetooth = async () => {
    try {
      if (deviceRef.current && deviceRef.current.gatt && deviceRef.current.gatt.connected) {
        deviceRef.current.gatt.disconnect();
      }
    } catch (err) {
      console.warn('disconnect error', err);
    } finally {
      setBluetoothConnected(false);
      cleanupBleConnection();
    }
  };

  // Compliance calculation
  const calculateCompliance = (hours) => {
    const compliance = Math.min(100, Math.round((hours / 10) * 100));
    return {
      compliance,
      isCompliant: compliance >= 80,
      suggestion: compliance >= 80 
        ? 'Great job! Keep up the good work.'
        : `Try to wear the device for ${Math.max(0, 10 - hours).toFixed(1)} more hours daily.`,
    };
  };

  // Logout function
  const handleLogout = () => {
    disconnectBluetooth();
    setIsLoggedIn(false);
    setUserType(null);
    setCurrentUser(null);
    setBluetoothConnected(false);
    setDeviceData(null);
    setSelectedPatient(null);
    setPatients([]);
    setComplianceData([]);
  };

  // Login Screen Component
  const LoginScreen = () => {
    const [name, setName] = useState('');
    const [id, setId] = useState('');

    const handleSubmit = (e) => {
      e.preventDefault();
      if (loading) return;
      if (userType === 'patient') {
        handlePatientLogin(name, id);
      } else if (userType === 'doctor') {
        handleDoctorLogin(name, id);
      }
    };

    return (
      <div className="container">
        <div className="text-center mb-8">
          <h1 className="mb-2">BraceFoot</h1>
          <p className="mb-4" style={{color:'#6366f1', fontWeight:600}}>
            {userType === 'patient' ? 'Patient Portal' : 'Doctor Dashboard'}
          </p>
        </div>
        <form onSubmit={handleSubmit}>
          <label>{userType === 'patient' ? 'Patient Name' : 'Doctor Name'}</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={userType === 'patient' ? 'Enter your name' : 'Enter doctor name'}
            required
            disabled={loading}
          />
          <label>{userType === 'patient' ? 'Patient ID' : 'Doctor ID'}</label>
          <input
            type="text"
            value={id}
            onChange={(e) => setId(e.target.value)}
            placeholder={userType === 'patient' ? 'e.g., P001' : 'e.g., D001'}
            required
            disabled={loading}
          />
          <button type="submit" disabled={loading}>
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
        <div className="mt-4 text-center">
          <button
            type="button"
            className="link-btn"
            onClick={() => setShowSignUp(true)}
            disabled={loading}
          >
            {"Don't have an account? Sign Up"}
          </button>
        </div>
        <div className="mt-6 text-center">
          <button
            className="link-btn"
            onClick={() => setUserType(null)}
            disabled={loading}
          >
            ← Back to selection
          </button>
        </div>
      </div>
    );
  };

  // Sign Up Screen Component
  const SignUpScreen = () => {
    const [name, setName] = useState('');
    const [id, setId] = useState('');

    const handleSignUp = async (e) => {
      e.preventDefault();
      if (loading) return;
      setLoading(true);
      try {
        const userPath = userType === 'patient' ? `patients/${id}` : `doctors/${id}`;
        const userRef = ref(database, userPath);
        const snapshot = await get(userRef);
        if (snapshot.exists()) {
          alert(`${userType === 'patient' ? 'Patient' : 'Doctor'} ID already exists. Please choose another.`);
        } else {
          // Create new user
          const newUser = { name };
          await set(userRef, newUser);
          // Auto-login after sign up
          setCurrentUser({ ...newUser, id, type: userType });
          setIsLoggedIn(true);
          if (userType === 'doctor') setPatients([]); // Doctor starts with no patients
        }
      } catch (error) {
        alert('Error signing up. Please try again.');
        console.error(error);
      } finally {
        setLoading(false);
      }
    };

    return (
      <div className="container">
        <div className="text-center mb-8">
          <h1 className="mb-2">BraceFoot</h1>
          <p className="mb-4" style={{color:'#6366f1', fontWeight:600}}>
            {userType === 'patient' ? 'Patient Sign Up' : 'Doctor Sign Up'}
          </p>
        </div>
        <form onSubmit={handleSignUp}>
          <label>{userType === 'patient' ? 'Patient Name' : 'Doctor Name'}</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={userType === 'patient' ? 'Enter your name' : 'Enter doctor name'}
            required
            disabled={loading}
          />
          <label>{userType === 'patient' ? 'Patient ID' : 'Doctor ID'}</label>
          <input
            type="text"
            value={id}
            onChange={(e) => setId(e.target.value)}
            placeholder={userType === 'patient' ? 'e.g., P001' : 'e.g., D001'}
            required
            disabled={loading}
          />
          <button type="submit" disabled={loading}>
            {loading ? 'Signing up...' : 'Sign Up'}
          </button>
        </form>
        <div className="mt-4 text-center">
          <button
            type="button"
            className="link-btn"
            onClick={() => setShowSignUp(false)}
            disabled={loading}
          >
            {'Already have an account? Sign In'}
          </button>
        </div>
        <div className="mt-6 text-center">
          <button
            className="link-btn"
            onClick={() => setUserType(null)}
            disabled={loading}
          >
            ← Back to selection
          </button>
        </div>
      </div>
    );
  };

  // User Type Selection Component
  const UserTypeSelection = () => {
    return (
      <div className="container">
        <div className="text-center mb-8">
          <h1 className="mb-2">BraceFoot System</h1>
          <p className="mb-4" style={{color:'#6366f1', fontWeight:600}}>Medical Device Monitoring Platform</p>
        </div>
        <div style={{ display: 'flex', gap: 24, justifyContent: 'center' }}>
          <div
            style={{ background: '#eef2ff', borderRadius: 12, padding: 24, cursor: 'pointer', minWidth: 180, textAlign: 'center', boxShadow: '0 2px 8px rgba(0,0,0,0.04)' }}
            onClick={() => setUserType('patient')}
          >
            <div style={{ fontSize: 32, marginBottom: 12 }}>🧑‍⚕️</div>
            <h3 style={{ fontWeight: 700, marginBottom: 8 }}>Patient Portal</h3>
            <p style={{ fontSize: 14, color: '#555' }}>Connect to your medical device and track your compliance</p>
          </div>
          <div
            style={{ background: '#e0f2f1', borderRadius: 12, padding: 24, cursor: 'pointer', minWidth: 180, textAlign: 'center', boxShadow: '0 2px 8px rgba(0,0,0,0.04)' }}
            onClick={() => setUserType('doctor')}
          >
            <div style={{ fontSize: 32, marginBottom: 12 }}>👨‍⚕️</div>
            <h3 style={{ fontWeight: 700, marginBottom: 8 }}>Doctor Dashboard</h3>
            <p style={{ fontSize: 14, color: '#555' }}>Monitor all your patients' compliance and device usage</p>
          </div>
        </div>
      </div>
    );
  };

  // Patient Dashboard Component
  const PatientDashboard = () => {
    const [complianceInfo, setComplianceInfo] = useState(null);

    useEffect(() => {
      if (deviceData) {
        const info = calculateCompliance(deviceData.hoursWorn);
        setComplianceInfo(info);
      }
    }, [deviceData]);

    useEffect(() => {
      if (currentUser && currentUser.id) {
        loadComplianceData(currentUser.id);
      }
    }, [currentUser]);

    return (
      <div className="container">
        <div className="text-center mb-8">
          <h1 className="mb-2">Patient Portal</h1>
          <p className="mb-4" style={{color:'#6366f1', fontWeight:600}}>Welcome, {currentUser?.name}</p>
          <button className="link-btn" onClick={handleLogout}>Logout</button>
        </div>
        <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 2px 8px rgba(0,0,0,0.04)', padding: 24, marginBottom: 24 }}>
          <h2 style={{ fontWeight: 600, marginBottom: 16 }}>Device Connection</h2>
          {!bluetoothConnected ? (
            <div className="text-center" style={{ padding: 24 }}>
              <div style={{ fontSize: 40, color: '#bbb', marginBottom: 16 }}>📱</div>
              <p style={{ color: '#555', marginBottom: 16 }}>Connect to your BraceFoot device via Bluetooth</p>
              <button onClick={connectToESP32} disabled={loading}>
                {loading ? 'Connecting...' : 'Connect Device'}
              </button>
            </div>
          ) : (
            <div className="text-center" style={{ padding: 24 }}>
              <div style={{ fontSize: 40, color: '#4f46e5', marginBottom: 16 }}>🔗</div>
              <p style={{ color: '#555', marginBottom: 16 }}>Device connected!</p>
              <button onClick={disconnectBluetooth} className="link-btn">Disconnect</button>
            </div>
          )}
        </div>
        <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 2px 8px rgba(0,0,0,0.04)', padding: 24, marginBottom: 24 }}>
          <h2 style={{ fontWeight: 600, marginBottom: 16 }}>Compliance Data</h2>
          {complianceData.length > 0 ? (
            <ul style={{ padding: 0, listStyle: 'none' }}>
              {complianceData.slice(-7).map((entry, idx) => (
                <li key={idx} style={{ marginBottom: 8, fontSize: 15 }}>
                  <b>{new Date(entry.date).toLocaleDateString()}</b>: {entry.compliance}% ({entry.hours}h)
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-center" style={{ color: '#888' }}>No compliance data available.</div>
          )}
        </div>
        {complianceInfo && (
          <div style={{ background: '#f1f5fd', borderRadius: 12, padding: 18, marginBottom: 24 }}>
            <b>Compliance:</b> {complianceInfo.compliance}%<br/>
            <span style={{ color: complianceInfo.isCompliant ? '#059669' : '#dc2626' }}>{complianceInfo.suggestion}</span>
          </div>
        )}
      </div>
    );
  };

  // Doctor Dashboard Component
  const DoctorDashboard = () => {
    return (
      <div className="container">
        <div className="text-center mb-8">
          <h1 className="mb-2">Doctor Dashboard</h1>
          <p className="mb-4" style={{color:'#6366f1', fontWeight:600}}>Welcome, Dr. {currentUser?.name}</p>
          <button className="link-btn" onClick={handleLogout}>Logout</button>
        </div>
        <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 2px 8px rgba(0,0,0,0.04)', padding: 24, marginBottom: 24 }}>
          <h2 style={{ fontWeight: 600, marginBottom: 16 }}>Patient Overview</h2>
          {patients.length > 0 ? (
            <ul style={{ padding: 0, listStyle: 'none' }}>
              {patients.map((patient) => (
                <li key={patient.id} style={{ marginBottom: 16, border: '1px solid #e5e7eb', borderRadius: 8, padding: 16, background: selectedPatient?.id === patient.id ? '#eef2ff' : '#fff', cursor: 'pointer' }} onClick={() => setSelectedPatient(patient)}>
                  <b>{patient.name}</b> ({patient.id})<br/>
                  Compliance: <span style={{ color: patient.currentCompliance >= 80 ? '#059669' : '#dc2626' }}>{patient.currentCompliance || 'N/A'}%</span>
                  <br/>Hours Worn: {patient.currentHours ? patient.currentHours.toFixed(1) + 'h' : 'N/A'}
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-center" style={{ color: '#888' }}>No patients assigned to you. Please contact administrator.</div>
          )}
        </div>
        {selectedPatient && (
          <div style={{ background: '#f1f5fd', borderRadius: 12, padding: 18, marginBottom: 24 }}>
            <h3 style={{ fontWeight: 600, marginBottom: 8 }}>Patient Details: {selectedPatient.name}</h3>
            <div style={{ fontSize: 15 }}>
              <b>Patient ID:</b> {selectedPatient.id}<br/>
              <b>Device ID:</b> {selectedPatient.deviceId || 'Not assigned'}<br/>
              <b>Last Updated:</b> {selectedPatient.lastUpdated ? new Date(selectedPatient.lastUpdated).toLocaleString() : 'Never'}<br/>
              <b>Current Hours/Day:</b> {selectedPatient.currentHours ? selectedPatient.currentHours.toFixed(1) + 'h' : 'N/A'}<br/>
              <b>Current Compliance:</b> <span style={{ color: selectedPatient.currentCompliance >= 80 ? '#059669' : '#dc2626' }}>{selectedPatient.currentCompliance || 'N/A'}%</span>
            </div>
            <button className="link-btn mt-4" onClick={() => setSelectedPatient(null)}>Close</button>
          </div>
        )}
      </div>
    );
  };

  // Main render logic
  if (!userType) {
    return <UserTypeSelection />;
  }

  if (showSignUp) {
    return <SignUpScreen />;
  }

  if (!isLoggedIn) {
    return <LoginScreen />;
  }

  return currentUser?.type === 'doctor' ? <DoctorDashboard /> : <PatientDashboard />;
};

export default App;
