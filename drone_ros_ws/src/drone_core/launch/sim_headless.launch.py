from launch import LaunchDescription
from launch_ros.actions import Node


def generate_launch_description():
    drone_sim_node = Node(
        package='drone_core',
        executable='drone_sim_node',
        name='drone_sim_node',
        output='screen',
    )

    rosbridge_node = Node(
        package='rosbridge_server',
        executable='rosbridge_websocket',
        name='rosbridge_websocket',
        output='screen',
        parameters=[
            {'port': 9090},
            {'address': '0.0.0.0'},
        ],
    )

    return LaunchDescription([
        drone_sim_node,
        rosbridge_node,
    ])
