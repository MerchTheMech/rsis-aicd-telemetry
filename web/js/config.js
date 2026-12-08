/* RSIS-AICD Telemetry - configuration.
 * Every topic, service, limit and threshold the app uses is here, so the robot side can change without
 * touching the UI code. Names match the robot software (rsis_interfaces); hardware values follow the final
 * report (MENG410 G4, Table 13 BOM, sec. 3.1-3.3): 2S LiPo packs, RoboPAN XL head, 0.25 m/s travel limit.
 * Values marked VERIFY are not measured on the built robot yet.
 */
window.RSIS = window.RSIS || {};
RSIS.CONFIG = {
  // ------------------------------------------------------------------ connection
  url: 'ws://rsis.local:9090',          // rosbridge_websocket on the Pi 5 (VERIFY hostname / IP on the site network)
  mediaBase: 'http://rsis.local:8080',  // rsis_telemetry web_server: serves this app + /media/<path under /data/rsis>
  mediaRoot: '/data/rsis',              // robot folder that web_server exposes read-only (images only)
  reconnectMinMs: 500,
  reconnectMaxMs: 5000,
  connectTimeoutMs: 6000,              // give up a connect attempt that hangs (wrong IP, mDNS not resolving)
  pingPeriodMs: 2000,                   // RTT probe via /rosapi/get_time
  sendBufferLimit: 64 * 1024,           // bytes queued in the socket: above this, drive commands are dropped, not queued

  // ------------------------------------------------------------------ subscriptions (throttle in ms, 0 = every message)
  sub: {
    baseStatus:  { topic: '/base/status',         type: 'rsis_interfaces/msg/BaseStatus',   throttle: 100,  staleS: 0.5 },
    safety:      { topic: '/safety/state',        type: 'rsis_interfaces/msg/SafetyState',  throttle: 100,  staleS: 0.5 },
    mission:     { topic: '/mission/state',       type: 'rsis_interfaces/msg/MissionState', throttle: 200,  staleS: 2.0 },
    cracks:      { topic: '/inspection/cracks',   type: 'rsis_interfaces/msg/CrackArray',   throttle: 0,    staleS: 0 },
    batMotor:    { topic: '/battery/motor',       type: 'sensor_msgs/msg/BatteryState',     throttle: 500,  staleS: 2.0 },
    batElec:     { topic: '/battery/electronics', type: 'sensor_msgs/msg/BatteryState',     throttle: 500,  staleS: 2.0 },
    odom:        { topic: '/odom',                type: 'nav_msgs/msg/Odometry',            throttle: 100,  staleS: 0.5 },
    pose:        { topic: '/pose',                type: 'geometry_msgs/msg/PoseWithCovarianceStamped', throttle: 200, staleS: 0 }, // slam_toolbox map pose (VERIFY topic)
    scan:        { topic: '/scan',                type: 'sensor_msgs/msg/LaserScan',        throttle: 250,  staleS: 0.6 },
    map:         { topic: '/map',                 type: 'nav_msgs/msg/OccupancyGrid',       throttle: 5000, staleS: 0 },
    cmdSafe:     { topic: '/cmd_vel_safe',        type: 'geometry_msgs/msg/Twist',          throttle: 100,  staleS: 0 },
    tofFront:    { topic: '/range/tof_front',     type: 'sensor_msgs/msg/Range',            throttle: 100,  staleS: 0.5 },
    tofRear:     { topic: '/range/tof_rear',      type: 'sensor_msgs/msg/Range',            throttle: 100,  staleS: 0.5 },
    ultrasonic:  { topic: '/range/ultrasonic',    type: 'sensor_msgs/msg/Range',            throttle: 100,  staleS: 0.5 },
    imu:         { topic: '/imu/base',            type: 'sensor_msgs/msg/Imu',              throttle: 200,  staleS: 0 },   // optional MPU-6050
    joints:      { topic: '/joint_states',        type: 'sensor_msgs/msg/JointState',       throttle: 100,  staleS: 1.0 },
    headAt:      { topic: '/head/at_target',      type: 'std_msgs/msg/Bool',                throttle: 200,  staleS: 0 },
    rgb:         { topic: '/oak/rgb/compressed',  type: 'sensor_msgs/msg/CompressedImage',  throttle: 200,  staleS: 1.5 }, // 5 fps of the 1024x768 q70 preview
    thermal:     { topic: '/thermal/colorized',   type: 'sensor_msgs/msg/CompressedImage',  throttle: 500,  staleS: 2.0 },
    hotspot:     { topic: '/thermal/hotspot',     type: 'std_msgs/msg/Float32MultiArray',   throttle: 500,  staleS: 2.0 },
    diagnostics: { topic: '/diagnostics',         type: 'diagnostic_msgs/msg/DiagnosticArray', throttle: 0, staleS: 0, queue: 100 },   // no throttle: many publishers share it
    headDiag:    { topic: '/head/diagnostics',    type: 'diagnostic_msgs/msg/DiagnosticArray', throttle: 0, staleS: 0 },
    navPath:     { topic: '/plan',                type: 'nav_msgs/msg/Path',                throttle: 1000, staleS: 0 },     // Nav2 global path
    rosout:      { topic: '/rosout',              type: 'rcl_interfaces/msg/Log',           throttle: 0,    staleS: 0, queue: 50 },
  },

  // ------------------------------------------------------------------ device strip
  // Each device collects DiagnosticStatus entries whose name contains one of `diag` (from /diagnostics: pi_monitor,
  // diagnostic_common_diagnostics, greenwave_monitor topic rates; /head/diagnostics) plus `local` checks on Rev F topics.
  diagStaleS: 6,
  devices: [
    { id: 'pi',      label: 'Pi 5',        part: 'Raspberry Pi 5 8 GB + Active Cooler', diag: ['pi5: Power and thermal', 'CPU Information', 'RAM Information', 'HD Usage'] },
    { id: 'wifi',    label: 'Wi-Fi',       part: 'Pi 5 dual-band 802.11ac',            diag: ['pi5: Wi-Fi'] },
    { id: 'esp32',   label: 'ESP32-S3',    part: 'ESP32-S3 DevKitC-1 (USB CDC)',        diag: ['/base/status'], local: 'esp32' },
    { id: 'drive',   label: 'Drive',       part: 'Sabertooth 2x32 (86 % duty cap) + Wild Thumper 75:1, encoders on the middle motors', diag: ['/odom'], local: 'drive' },
    { id: 'lidar',   label: 'LiDAR',       part: 'SLAMTEC RPLIDAR C1 (sllidar_ros2)',  diag: ['/scan'] },
    { id: 'oak',     label: 'OAK-D Lite',  part: 'Luxonis OAK-D Lite (DepthAI)',       diag: ['/oak/rgb/camera_info', '/oak/depth/camera_info'] },
    { id: 'thermal', label: 'Thermal',     part: 'Waveshare MLX90640-D55 32 × 24 (I2C)', diag: ['/thermal/image'] },
    { id: 'head',    label: 'Head',        part: 'RoboPAN XL: S3003 pan + MG996R tilt (Pi PWM), 2 COB LED panels; angles estimated (no servo feedback)', diag: ['pan_tilt', '/joint_states'] },
    { id: 'tof',     label: 'ToF ×2',      part: 'TOF400C VL53L1X front + rear, 25° down (drop-off)', diag: ['/range/tof_front', '/range/tof_rear'], local: 'tof' },
    { id: 'us',      label: 'Ultrasonic',  part: 'DFRobot A02YYUW (front, UART)',      diag: ['/range/ultrasonic'], local: 'us' },
    { id: 'packs',   label: 'Packs',       part: '2 × ProFuse 2S 5000 mAh LiPo (motor + logic)', diag: [], local: 'packs' },
  ],

  // ------------------------------------------------------------------ outputs
  pub: {
    teleop:  { topic: '/cmd_vel_teleop', type: 'geometry_msgs/msg/Twist' },     // goes THROUGH the safety supervisor
    head:    { topic: '/head/command',   type: 'rsis_interfaces/msg/HeadCommand' },
    leds:    { topic: '/head/leds',      type: 'std_msgs/msg/UInt8' },          // bit0 left panel, bit1 right panel
    initialPose: { topic: '/initialpose', type: 'geometry_msgs/msg/PoseWithCovarianceStamped' },   // slam_toolbox localization
    goal:    { topic: '/goal_pose',      type: 'geometry_msgs/msg/PoseStamped' },   // Nav2 bt_navigator (same as RViz "2D Goal Pose")
  },
  srv: {
    arm:          { name: '/base/arm',          type: 'std_srvs/srv/SetBool' },
    rearm:        { name: '/safety/rearm',      type: 'std_srvs/srv/Trigger' },
    setMode:      { name: '/safety/set_mode',   type: 'rsis_interfaces/srv/SetMode' },
    missionStart: { name: '/mission/start',     type: 'rsis_interfaces/srv/StartMission' },
    missionPause: { name: '/mission/pause',     type: 'std_srvs/srv/Trigger' },
    missionResume:{ name: '/mission/resume',    type: 'std_srvs/srv/Trigger' },
    missionAbort: { name: '/mission/abort',     type: 'std_srvs/srv/Trigger' },
    headPark:     { name: '/head/park',         type: 'std_srvs/srv/Trigger' },
    capture:      { name: '/oak/capture_still', type: 'rsis_interfaces/srv/CaptureStill' },
    getTime:      { name: '/rosapi/get_time',   type: 'rosapi_msgs/srv/GetTime' },
    camMode:      { name: '/oak/set_mode',      type: 'rsis_interfaces/srv/SetMode' },          // patrol / inspect
    saveGraph:    { name: '/slam_toolbox/serialize_map', type: 'slam_toolbox/srv/SerializePoseGraph' },
    saveImage:    { name: '/slam_toolbox/save_map',      type: 'slam_toolbox/srv/SaveMap' },
    navCancel:    { name: '/navigate_to_pose/_action/cancel_goal', type: 'action_msgs/srv/CancelGoal' },   // VERIFY via rosbridge
  },

  // ------------------------------------------------------------------ operations API (rsis-ops.service, same host as the app)
  mapsDir: '/data/rsis/maps',
  plan: { standoff: 0.45, overlap: 0.25, tiltMin: 15, tiltMax: 55 },    // tools/make_wall_mission.py defaults (RoboPAN tilt +15..+90)
  gamepad: { deadman: 4, turbo: 5, stop: 9, axisX: 0, axisY: 1 },       // PS5 in the browser: hold L1 to drive, R1 full scale, Options = STOP

  // ------------------------------------------------------------------ teleop (supervisor caps again: v_max 0.50, w_max 1.5)
  teleop: {
    vMax: 0.25,          // m/s at full stick: report 3.1.1, no more than 0.25 m/s (0.20 near edges until T-08)
    vRevMax: 0.20,       // m/s reverse
    wMax: 1.00,          // rad/s
    rateHz: 10,          // > 2x the supervisor cmd_stale_s = 0.5 s
    keyAccel: 2.5,       // 1/s ramp of keyboard commands (0 -> full in 0.4 s)
  },

  // ------------------------------------------------------------------ head (final report 3.1.4 / 3.3.5, config/head_servo.yaml)
  head: {
    panMinDeg: -90, panMaxDeg: 90,     // S3003 with extended pulses (datasheet +-45 deg) VERIFY T-11
    tiltMinDeg: 15, tiltMaxDeg: 90,    // + = camera looks up; +15 = lowest at every pan, +90 = straight up
    tiltParkDeg: 90,                   // parked up while driving (CG over the tilt axis)
    tiltWallDeg: 30,                   // 'look at wall' preset
    panRateMax: 1.0,                   // rad/s for the pad (the app moves position targets: works with hobby servos)
    jointPan: 'pan_joint', jointTilt: 'tilt_joint',
  },

  // ------------------------------------------------------------------ power (report 3.1.6 / 3.3.8: 2 x ProFuse 2S 7.4 V 5000 mAh 65C LiPo)
  battery: {
    chemistry: 'LiPo 2S 7.4 V',
    cells: 2,
    fullV: 8.4,                // 4.20 V/cell
    cutoffV: 6.6,              // 3.3 V/cell under load: ESP32 stops the base (report: 6.6 V empty pack)
    warnV: 7.0,                // 3.5 V/cell: ESP32 warning on the logic pack
    missionEndPct: 20,         // end missions at 20 % SOC (~3.73 V/cell at rest)
    capacityAh: 5.0,
    runtimeMin: 98,            // calculated, logic pack limits the mission (report 3.3.8); 78 min with AI always on
    // resting voltage per cell -> SOC (typical LiPo curve, same table as rsis_base/battery.py). Reads LOW under load.
    curve: [[3.27, 0], [3.61, 5], [3.69, 10], [3.71, 15], [3.73, 20], [3.75, 25], [3.77, 30], [3.79, 35], [3.80, 40], [3.82, 45],
      [3.84, 50], [3.85, 55], [3.87, 60], [3.91, 65], [3.95, 70], [3.98, 75], [4.02, 80], [4.08, 85], [4.11, 90], [4.15, 95], [4.20, 100]],
  },

  // ------------------------------------------------------------------ inspection (inspection.yaml)
  severity: { hairline: 0.3, fine: 1.0, medium: 3.0 },  // upper limits in mm, above medium = wide

  // ------------------------------------------------------------------ geometry (URDF, robot frame +X fwd, +Y left)
  laser: { x: 0.085, y: 0.0, yaw: Math.PI },   // RPLIDAR C1 on the lid at (85, 0), scan plane ~230 mm (CAD); yaw pi VERIFY
  footprint: { length: 0.44, width: 0.32 },    // m, Nav2 footprint 440 x 320 mm (Decisions file sec. 6)
  safety: { stopRadius: 1.5, slowRadius: 3.0, lidarBox: [0.21, 0.35, 0.18] },
  ranges: { tofStopMm: 284, usSlowMm: 800, usStopMm: 250 },
};
