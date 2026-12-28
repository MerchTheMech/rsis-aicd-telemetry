/* RSIS-AICD Telemetry - configuration.
 * Every topic, service and limit the app uses. Names match the robot software 2.0 (rsis_interfaces, telemetry.launch.py);
 * hardware values follow the design report (MENG410 G4) and the drawings RSIS-E-001 to E-005.
 */
window.RSIS = window.RSIS || {};
RSIS.VERSION = '2.0.0';
RSIS.CONFIG = {
  // ------------------------------------------------------------------ connection
  url: 'ws://rsis.local:9090',          // rosbridge on the Raspberry Pi 5
  mediaBase: 'http://rsis.local:8080',  // rsis_telemetry web server: this app, files, robot operations
  mediaRoot: '/data/rsis',
  mapsDir: '/data/rsis/maps',
  reconnectMinMs: 500, reconnectMaxMs: 5000, connectTimeoutMs: 6000,
  pingPeriodMs: 2000,
  sendBufferLimit: 64 * 1024,           // bytes queued in the socket: above this, drive commands are dropped, not queued

  // ------------------------------------------------------------------ subscriptions (throttle in ms; staleS = no data after this)
  sub: {
    baseStatus:  { topic: '/base/status',         type: 'rsis_interfaces/msg/BaseStatus',   throttle: 100,  staleS: 1.0 },
    driver:      { topic: '/base/driver',         type: 'rsis_interfaces/msg/DriverStatus', throttle: 200,  staleS: 1.5 },
    power:       { topic: '/power/state',         type: 'rsis_interfaces/msg/PowerState',   throttle: 0,    staleS: 3.5 },
    radio:       { topic: '/link/state',          type: 'rsis_interfaces/msg/LinkState',    throttle: 0,    staleS: 3.0 },
    safety:      { topic: '/safety/state',        type: 'rsis_interfaces/msg/SafetyState',  throttle: 100,  staleS: 1.0 },
    mission:     { topic: '/mission/state',       type: 'rsis_interfaces/msg/MissionState', throttle: 200,  staleS: 2.0 },
    cracks:      { topic: '/inspection/cracks',   type: 'rsis_interfaces/msg/CrackArray',   throttle: 0,    staleS: 0 },
    odom:        { topic: '/odom',                type: 'nav_msgs/msg/Odometry',            throttle: 100,  staleS: 1.0 },
    pose:        { topic: '/robot/pose',          type: 'geometry_msgs/msg/PoseStamped',    throttle: 0,    staleS: 2.0 },
    poseKnown:   { topic: '/robot/pose_known',    type: 'std_msgs/msg/Bool',                throttle: 0,    staleS: 2.0 },
    scan:        { topic: '/scan',                type: 'sensor_msgs/msg/LaserScan',        throttle: 250,  staleS: 1.5 },
    map:         { topic: '/map',                 type: 'nav_msgs/msg/OccupancyGrid',       throttle: 3000, staleS: 0 },
    tofFront:    { topic: '/range/tof_front',     type: 'sensor_msgs/msg/Range',            throttle: 200,  staleS: 1.0 },
    tofRear:     { topic: '/range/tof_rear',      type: 'sensor_msgs/msg/Range',            throttle: 200,  staleS: 1.0 },
    ultrasonic:  { topic: '/range/ultrasonic',    type: 'sensor_msgs/msg/Range',            throttle: 200,  staleS: 1.0 },
    joints:      { topic: '/joint_states',        type: 'sensor_msgs/msg/JointState',       throttle: 100,  staleS: 1.0 },
    lights:      { topic: '/head/leds_state',     type: 'std_msgs/msg/UInt8',               throttle: 200,  staleS: 0 },
    rgb:         { topic: '/oak/rgb/compressed',  type: 'sensor_msgs/msg/CompressedImage',  throttle: 150,  staleS: 2.0 },
    thermal:     { topic: '/thermal/colorized',   type: 'sensor_msgs/msg/CompressedImage',  throttle: 500,  staleS: 3.0 },
    hotspot:     { topic: '/thermal/hotspot',     type: 'std_msgs/msg/Float32MultiArray',   throttle: 500,  staleS: 3.0 },
    diagnostics: { topic: '/diagnostics',         type: 'diagnostic_msgs/msg/DiagnosticArray', throttle: 0, staleS: 0, queue: 100 },
    headDiag:    { topic: '/head/diagnostics',    type: 'diagnostic_msgs/msg/DiagnosticArray', throttle: 0, staleS: 0 },
    navPath:     { topic: '/plan',                type: 'nav_msgs/msg/Path',                throttle: 1000, staleS: 0 },
    navStatus:   { topic: '/navigate_to_pose/_action/status', type: 'action_msgs/msg/GoalStatusArray', throttle: 0, staleS: 0 },
    rosout:      { topic: '/rosout',              type: 'rcl_interfaces/msg/Log',           throttle: 0,    staleS: 0, queue: 50 },
  },

  // ------------------------------------------------------------------ devices on the System page
  // diag = DiagnosticStatus names (exact topic or part of the name) from pi_monitor, rate_monitor, diagnostic_common_diagnostics, servo_head
  diagStaleS: 10,
  devices: [
    { id: 'pi',      label: 'Raspberry Pi 5',       part: 'main computer',                        diag: ['Power and thermal', 'CPU', 'RAM', 'HD'] },
    { id: 'esp32',   label: 'ESP32-S3',             part: 'base controller',                      diag: ['/base/status'] },
    { id: 'drive',   label: 'Sabertooth 2x32',      part: 'motor driver, wheel encoders',         diag: ['/odom'] },
    { id: 'lidar',   label: 'RPLIDAR C1',           part: 'LiDAR',                                diag: ['/scan'] },
    { id: 'oak',     label: 'OAK-D Lite',           part: 'inspection camera',                    diag: ['/oak/rgb/camera_info'] },
    { id: 'thermal', label: 'MLX90640',             part: 'thermal camera',                       diag: ['/thermal/image'] },
    { id: 'head',    label: 'Pan-tilt head',        part: 'two FS5115M servos, LED panels',       diag: ['pan_tilt', '/joint_states'] },
    { id: 'tof',     label: 'VL53L1X front, rear',  part: 'drop sensors',                         diag: ['/range/tof_front', '/range/tof_rear'] },
    { id: 'us',      label: 'A02YYUW',              part: 'ultrasonic, front',                    diag: ['/range/ultrasonic'] },
  ],

  // ------------------------------------------------------------------ outputs
  pub: {
    teleop:  { topic: '/cmd_vel_teleop', type: 'geometry_msgs/msg/Twist' },     // goes through the safety supervisor
    head:    { topic: '/head/command',   type: 'rsis_interfaces/msg/HeadCommand' },
    leds:    { topic: '/head/leds',      type: 'std_msgs/msg/UInt8' },          // brightness 0..100 %
    initialPose: { topic: '/initialpose', type: 'geometry_msgs/msg/PoseWithCovarianceStamped' },
    goal:    { topic: '/goal_pose',      type: 'geometry_msgs/msg/PoseStamped' },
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
    saveGraph:    { name: '/slam_toolbox/serialize_map', type: 'slam_toolbox/srv/SerializePoseGraph' },
    saveImage:    { name: '/slam_toolbox/save_map',      type: 'slam_toolbox/srv/SaveMap' },
    navCancel:    { name: '/navigate_to_pose/_action/cancel_goal', type: 'action_msgs/srv/CancelGoal' },
  },

  // ------------------------------------------------------------------ driving (the supervisor and the ESP32 limit again)
  teleop: { vMax: 0.25, vRevMax: 0.20, wMax: 1.00, rateHz: 10, keyAccel: 2.5 },      // report 3.1.1: at most 0.25 m/s
  gamepad: { deadman: 4, turbo: 5, stop: 9, axisX: 0, axisY: 1 },
  head: { panMinDeg: -90, panMaxDeg: 90, tiltMinDeg: 15, tiltMaxDeg: 90, tiltParkDeg: 90, tiltWallDeg: 30, panRateMax: 1.0, jointPan: 'pan_joint', jointTilt: 'tilt_joint' },

  // ------------------------------------------------------------------ inspection
  plan: { standoff: 0.45, overlap: 0.25, tiltMin: 15, tiltMax: 55, driveSpeed: 0.20, stopS: 5, photoS: 6 },   // the last three estimate the duration
  severity: { hairline: 0.3, fine: 1.0, medium: 3.0 },   // upper limits in mm (inspection.yaml); above medium = wide

  // ------------------------------------------------------------------ geometry (URDF, robot frame +X forward, +Y left)
  laser: { x: 0.085, y: 0.0, yaw: Math.PI },
  footprint: { length: 0.44, width: 0.32 },
  ranges: { dropMm: 284, usSlowMm: 800, usStopMm: 250 },
};
